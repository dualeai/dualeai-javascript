// The credential of each request. A service token, or the sign-in of a person, is exchanged for a platform token, which
// a call renews before its end. Only this exchange carries the service token, and nothing ever carries the secret of the
// platform token: both sides compute it from the public keys that they give each other.
import { DualeAIAuthError } from "./exceptions.js";
import { abortable, answerError, parseJson, problemOf, settlesWithin } from "./events/client.js";
import { challenge, fromHex, platformFetch, refusedOutside } from "./events/http-transport.js";
import type { ServiceKeys } from "./events/http-transport.js";
import { platformTokenPlatformTokenIssueResponseSchema } from "./models/platform-token.zod.js";
import { onWorkers } from "./runtime.js";
import type { Logger, SignInCredential, SignInOptions } from "./types.js";
import { readWire, toHex } from "./wire.js";

/** What encrypts a request, and who it speaks for. SDK objects with different Agents share it, so it names none. */
export interface PlatformToken {
  /** Names the token in each request. It is public. */
  readonly pskId: string;
  readonly psk: string;
  readonly tenantId: string;
  /** The ID of the service account, or of the person, that signed in. */
  readonly identityId: string;
}

export interface CredentialProvider {
  /** Throws `signal.reason` after an abort. */
  get(signal: AbortSignal): Promise<PlatformToken>;
  /** Forgets a token that a service refused. False when no other one is to be expected. */
  refused(pskId: string): boolean;
  /** The keys of the services, for every SDK object that shares the token. */
  keys(): ServiceKeys;
}

/** Two tries that nothing asks for, a renewal before the end or one after a refusal, are at least this far apart. */
const PAUSE_MS = 60_000;
/** For one exchange, which can outlive the calls that wait for it. A person can have to sign in again. */
export const EXCHANGE_MS = 60_000;
/** The longest that a call waits for a renewal while its token still holds. */
const RENEWAL_MS = 5_000;

interface Held {
  readonly token: PlatformToken;
  /** From then on, a call renews it. Until it ends, the call goes on without a renewal when that fails. */
  readonly renewAt: number;
  readonly endsAt: number;
}
/**
 * The platform token of one service token or person, and the keys of the services that its requests used. No timer renews
 * them, a call does.
 */
interface Shelf {
  held: Held | undefined;
  /** The one that goes on, for every call that needs it. */
  exchange: Promise<Held> | undefined;
  /** No renewal before the end until then. */
  renewalPausedUntil: number;
  /** No new token for a refused one until then. */
  refusalPausedUntil: number;
  /** By token: a refusal forgets the key too, which the SDK objects of another token must not pay for. */
  readonly keys: ServiceKeys;
}
function emptyShelf(): Shelf {
  return { held: undefined, exchange: undefined, renewalPausedUntil: 0, refusalPausedUntil: 0, keys: new Map() };
}

/** For all the SDK objects of the process: a server can make one for each request. Found by address and whole token. */
const serviceShelves = new Map<string, Shelf>();

function serviceShelf(endpoint: string, token: string): Shelf {
  const key = JSON.stringify([endpoint, token]);
  let shelf = serviceShelves.get(key);
  if (shelf === undefined) {
    for (const [other, { held, exchange }] of serviceShelves) {
      if (exchange === undefined && (held === undefined || held.endsAt <= Date.now())) serviceShelves.delete(other);
    }
    shelf = emptyShelf();
    serviceShelves.set(key, shelf);
  }
  return shelf;
}

/** The credential of a service token. `token` throws when there is none that can be used. `exchangeMs`: for one exchange. */
export function serviceCredentials(
  endpoint: () => string,
  token: () => string,
  log: Logger,
  exchangeMs: number,
): CredentialProvider {
  return provider(
    () => serviceShelf(endpoint(), token()),
    log,
    // TODO: `token()` reads the environment again here. When DUALEAI_TOKEN changes just after the call began, the new token
    // goes to the address of the old one, and its credential is kept under the old one. Read it once for each exchange.
    (signal) => issue(endpoint(), signal, undefined, () => Promise.resolve({ authorization: `Bearer ${token()}` })),
    exchangeMs,
  );
}

/** The credential of a person, who acts in one Tenant. */
export function personCredentials(
  endpoint: () => string,
  { signIn, tenantId }: SignInOptions,
  log: Logger,
): CredentialProvider {
  // Never shared: another SDK of the process can speak for another person.
  const shelf = emptyShelf();
  return provider(
    () => shelf,
    log,
    async (signal) => {
      let credential: SignInCredential;
      let accessToken: unknown;
      try {
        credential = await signIn.getCredential();
        // Here, since the function of the developer can also give nothing.
        ({ accessToken } = credential);
      } catch (error) {
        throw new DualeAIAuthError("The sign-in gave no credential.", { cause: error });
      }
      if (typeof accessToken !== "string" || !/^(?!dualeai_)[\x21-\x7e]+$/.test(accessToken)) {
        throw new DualeAIAuthError("`accessToken` is not the access token of a person.", {});
      }
      return issue(endpoint(), signal, tenantId, async (url, nonce) => {
        try {
          const dpop = await credential.createProof(url, "POST", nonce);
          return { authorization: `DPoP ${accessToken}`, dpop };
        } catch (error) {
          throw new DualeAIAuthError("The sign-in gave no proof.", { cause: error });
        }
      });
    },
    EXCHANGE_MS,
  );
}

function provider(
  shelfOf: () => Shelf,
  log: Logger,
  start: (signal: AbortSignal) => Promise<Held>,
  exchangeMs: number,
): CredentialProvider {
  return {
    async get(signal) {
      const shelf = shelfOf();
      const { held } = shelf;
      const now = Date.now();
      const holds = held !== undefined && now < held.endsAt;
      if (holds && (now < held.renewAt || performance.now() < shelf.renewalPausedUntil)) return held.token;
      shelf.renewalPausedUntil = performance.now() + PAUSE_MS;
      try {
        const renewal = renew(shelf, start, exchangeMs, signal);
        // The exchange goes on without this call, for the next ones.
        if (holds && !(await settlesWithin(renewal, RENEWAL_MS))) {
          throw new DOMException("The renewal takes too long.", "TimeoutError");
        }
        return (await renewal).token;
      } catch (error) {
        signal.throwIfAborted();
        if (!holds) throw error;
        const minutes = Math.round((held.endsAt - now) / 60_000);
        log.warn(`The access to Duale AI ends in ${minutes} min: it could not be renewed. The SDK tries again.`, {
          error,
        });
        return held.token;
      }
    },
    refused(pskId) {
      const shelf = shelfOf();
      // Another call has already replaced it.
      if (shelf.held?.token.pskId !== pskId) return true;
      if (performance.now() < shelf.refusalPausedUntil) return false;
      shelf.refusalPausedUntil = performance.now() + PAUSE_MS;
      shelf.held = undefined;
      return true;
    },
    keys: () => shelfOf().keys,
  };
}

/** The calls that need a token at the same time share one exchange, which goes on when one of them is given up. */
async function renew(
  shelf: Shelf,
  start: (signal: AbortSignal) => Promise<Held>,
  exchangeMs: number,
  signal: AbortSignal,
): Promise<Held> {
  // On Workers, a request cannot wait for the connection of another request.
  if (onWorkers()) return (shelf.held = await abortable(start(signal), signal));
  if (shelf.exchange === undefined) {
    const limit = AbortSignal.timeout(exchangeMs);
    shelf.exchange = abortable(start(limit), limit)
      .then((held) => (shelf.held = held))
      .finally(() => (shelf.exchange = undefined));
  }
  return abortable(shelf.exchange, signal);
}

/** `tenantId`: where a person acts. A service token says it itself. `prove` gives the headers that say who asks. */
async function issue(
  endpoint: string,
  signal: AbortSignal,
  tenantId: string | undefined,
  prove: (url: string, nonce: string | undefined) => Promise<Record<string, string>>,
): Promise<Held> {
  const url = `${endpoint}/profile/v1/raw/platform-token`;
  const pair = await crypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"]);
  const body = JSON.stringify({
    client_public_key: toHex(await crypto.subtle.exportKey("raw", pair.publicKey)),
    tenant_id: tenantId,
  });
  const ask = async (nonce: string | undefined): Promise<Response> => {
    const headers = { ...(await prove(url, nonce)), "content-type": "application/json" };
    return platformFetch(url, { method: "POST", headers, body, signal });
  };

  // For a person, the first answer gives the nonce of the proof (RFC 9449, section 9). It soon ends, so it is not kept.
  let response = await ask(undefined);
  const nonce = response.headers.get("dpop-nonce");
  if (nonce !== null && challenge(response).includes("use_dpop_nonce")) {
    await response.body?.cancel();
    response = await ask(nonce);
  }
  if (response.status !== 201) throw await exchangeFailure(response);

  const json = parseJson(await response.text(), "the credential");
  const answer = readWire(platformTokenPlatformTokenIssueResponseSchema, json, "the credential");
  const endsAt = Date.parse(answer.valid_until);
  return {
    token: {
      pskId: answer.psk_id,
      psk: await derivePsk(pair.privateKey, answer.issuer_public_key),
      tenantId: answer.tenant_id,
      // `service_account:<ID>` or `user:<ID>`.
      identityId: answer.identity.slice(answer.identity.indexOf(":") + 1),
    },
    // The random part spreads the processes that started together.
    renewAt: endsAt - (endsAt - Date.now()) * (0.25 + 0.05 * Math.random()),
    endsAt,
  };
}

/** X25519, then HKDF-SHA-256 (RFC 5869) without salt. */
async function derivePsk(privateKey: CryptoKey, issuerPublicKey: string): Promise<string> {
  const { subtle } = crypto;
  const issuer = await subtle.importKey("raw", fromHex(issuerPublicKey), { name: "X25519" }, false, []);
  const shared = await subtle.deriveBits({ name: "X25519", public: issuer }, privateKey, 256);
  const key = await subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const info = new TextEncoder().encode("dualeai-platform-token/1");
  const bits = await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info }, key, 256);
  return `dualeai_${toHex(bits)}`;
}

async function exchangeFailure(response: Response): Promise<Error> {
  const problem = problemOf(await response.text());
  // Without a text of Duale AI, its status says all.
  if (problem === null) return refusedOutside(response);
  const error = answerError(response.status, problem);
  if (!challenge(response).includes("invalid_dpop_proof")) return error;
  // Duale AI names the field of the proof that is wrong, such as `htu`, and not the function that wrote it.
  const message = `Duale AI refused the proof of the sign-in (${problem.detail}). Check what \`createProof()\` signs, and the clock of this device.`;
  return new DualeAIAuthError(message, error);
}
