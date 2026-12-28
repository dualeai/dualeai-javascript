// The credential of each request. An API token, or the sign-in of a person, is exchanged for a platform token that
// lives for hours or minutes. Only this exchange carries the API token, and nothing ever carries the secret of the
// platform token: both sides compute it from the public keys that they give each other.
import { DualeAIAuthError } from "./exceptions.js";
import { abortable, answerError, parseJson, problemOf, settlesWithin } from "./events/client.js";
import { challenge, fromHex, outerFailure, platformFetch } from "./events/http-transport.js";
import type { Caller } from "./events/transport.js";
import { platformTokenPlatformTokenIssueResponseSchema } from "./models/platform-token.zod.js";
import { onWorkers } from "./runtime.js";
import type { Logger, SignInCredential, SignInOptions } from "./types.js";
import { readWire, toHex } from "./wire.js";

interface PlatformToken {
  /** Names the token in each request. It is public. */
  readonly pskId: string;
  readonly psk: string;
  readonly caller: Caller;
}

export interface CredentialProvider {
  /** Throws `signal.reason` after an abort. */
  get(signal: AbortSignal): Promise<PlatformToken>;
  /** Forgets a token that a service refused. False when no other one is to be expected. */
  refused(pskId: string): boolean;
}

/** Two tries that nothing asks for, a renewal before the end or one after a refusal, are at least this far apart. */
const PAUSE_MS = 60_000;
/** For one exchange, which can outlive the calls that wait for it. A person can have to sign in again. */
const EXCHANGE_MS = 60_000;
/** The longest that a call waits for a renewal while its token still holds. */
const RENEWAL_MS = 5_000;

interface Held {
  readonly token: PlatformToken;
  /** From then on, a call renews it. Until it ends, the call goes on without a renewal when that fails. */
  readonly renewAt: number;
  readonly endsAt: number;
}
/** The platform token of one Agent or person. It is made of plain values: no timer renews it, a call does. */
interface Shelf {
  held: Held | undefined;
  /** The one that goes on, for every call that needs it. */
  exchange: Promise<Held> | undefined;
  /** No renewal before the end until then. */
  renewalPausedUntil: number;
  /** No new token for a refused one until then. */
  refusalPausedUntil: number;
}
function emptyShelf(): Shelf {
  return { held: undefined, exchange: undefined, renewalPausedUntil: 0, refusalPausedUntil: 0 };
}

/** For all the SDK objects of the program: a server can make one for each request. Found by address and whole token. */
const agentShelves = new Map<string, Shelf>();

function agentShelf(endpoint: string, token: string): Shelf {
  const key = JSON.stringify([endpoint, token]);
  let shelf = agentShelves.get(key);
  if (shelf === undefined) {
    for (const [other, { held, exchange }] of agentShelves) {
      if (exchange === undefined && (held === undefined || held.endsAt <= Date.now())) agentShelves.delete(other);
    }
    shelf = emptyShelf();
    agentShelves.set(key, shelf);
  }
  return shelf;
}

/** The credential of an Agent. `token` throws when there is none that can be used. */
export function agentCredentials(endpoint: () => string, token: () => string, log: Logger): CredentialProvider {
  return provider(
    () => agentShelf(endpoint(), token()),
    log,
    (signal) => issue(endpoint(), signal, undefined, () => Promise.resolve({ authorization: `Bearer ${token()}` })),
  );
}

/** The credential of a person, who acts on one Agent of one Tenant. */
export function personCredentials(
  endpoint: () => string,
  { signIn, tenantId, agentId }: SignInOptions,
  log: Logger,
): CredentialProvider {
  // Never shared: another SDK of the program can speak for another person.
  const shelf = emptyShelf();
  const caller: Caller = {
    tenantId,
    agentId,
    tasksPath: `/v1/hpke/tenants/${tenantId}/agents/${agentId}/tasks`,
  };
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
      return issue(endpoint(), signal, caller, async (url, nonce) => {
        try {
          const dpop = await credential.createProof(url, "POST", nonce);
          return { authorization: `DPoP ${accessToken}`, dpop };
        } catch (error) {
          throw new DualeAIAuthError("The sign-in gave no proof.", { cause: error });
        }
      });
    },
  );
}

function provider(
  shelfOf: () => Shelf,
  log: Logger,
  start: (signal: AbortSignal) => Promise<Held>,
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
        const renewal = renew(shelf, start, signal);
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
  };
}

/** The calls that need a token at the same time share one exchange, which goes on when one of them is given up. */
async function renew(shelf: Shelf, start: (signal: AbortSignal) => Promise<Held>, signal: AbortSignal): Promise<Held> {
  // On Workers, a request cannot wait for the connection of another request.
  if (onWorkers()) return (shelf.held = await abortable(start(signal), signal));
  if (shelf.exchange === undefined) {
    const limit = AbortSignal.timeout(EXCHANGE_MS);
    shelf.exchange = abortable(start(limit), limit)
      .then((held) => (shelf.held = held))
      .finally(() => (shelf.exchange = undefined));
  }
  return abortable(shelf.exchange, signal);
}

/** `person`: who acts, and where. An API token says it itself. `prove` gives the headers that say who asks. */
async function issue(
  endpoint: string,
  signal: AbortSignal,
  person: Caller | undefined,
  prove: (url: string, nonce: string | undefined) => Promise<Record<string, string>>,
): Promise<Held> {
  const url = `${endpoint}/profile/v1/raw/platform-token`;
  const pair = await crypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"]);
  const body = JSON.stringify({
    client_public_key: toHex(await crypto.subtle.exportKey("raw", pair.publicKey)),
    tenant_id: person?.tenantId,
  });
  const ask = async (nonce: string | undefined): Promise<Response> => {
    const headers = { ...(await prove(url, nonce)), "content-type": "application/json" };
    return platformFetch(url, { method: "POST", headers, body, signal });
  };

  // For a person, the first answer gives the nonce of the proof (RFC 9449, section 8). It soon ends, so it is not kept.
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
      caller: person ?? {
        tenantId: answer.tenant_id,
        // An API token always acts as its Agent: `agent:<ID>`.
        agentId: answer.identity.slice("agent:".length),
        tasksPath: "/v1/hpke/tasks",
      },
    },
    // The random part spreads the programs that started together.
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
  if (problem === null) return outerFailure(response.status);
  const error = answerError(response.status, problem);
  if (!challenge(response).includes("invalid_dpop_proof")) return error;
  // Duale AI names the field of the proof that is wrong, such as `htu`, and not the function that wrote it.
  const message = `Duale AI refused the proof of the sign-in (${problem.detail}). Check what \`createProof()\` signs, and the clock of this device.`;
  return new DualeAIAuthError(message, error);
}
