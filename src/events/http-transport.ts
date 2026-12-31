// Sends every request to Duale AI and to its file storage. What a service reads travels inside an encrypted request
// (HPKE, RFC 9180), so that whoever stands on the way sees neither its path nor its content. Files, and the exchange of
// the credential (`platform-token.ts`), use HTTPS alone.
import { createHpkeFetch, HpkeEndpoint, HpkeError } from "#hpke-http";
import type { HpkeKeyLease } from "#hpke-http";
import type { Config } from "../config.js";
import { BusinessError, ConfigurationError, DualeAIConnectionError, DualeAIError } from "../exceptions.js";
import { isPage, onWorkers } from "../runtime.js";
import { keyRefusal } from "../trusted-roots.js";
import type { TrustedRoots } from "../trusted-roots.js";
import type { JsonValue } from "../types.js";
import { VERSION } from "../version.js";
import { lost, SEND_LESS } from "./transport.js";
import type { Service, Transport } from "./transport.js";

/** The largest request that a service of Duale AI opens. Above it, its refusal gives no reason. */
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

/**
 * Between them, Duale AI accepts the clock of this machine: "Check the time" in `PROTOCOL.md` of hpke-http.
 */
const FURTHEST_AHEAD_MS = 30_000;
const FURTHEST_BEHIND_MS = 330_000;

/**
 * The refusal of a date too far from the clock of Duale AI holds these bytes: "Check the time" in the same file. Inside a
 * text of a service, JSON writes each quote as `\"`.
 */
const WRONG_DATE = '"type":"https://iana.org/assignments/http-problem-types#date"';

/** Names the SDK to the service, inside each encrypted request too. Chrome takes it out of the requests of a page. */
const USER_AGENT = `dualeai-js/${VERSION}`;

/** The public key of one service, while its record allows. */
interface ServiceKey {
  readonly source: HpkeEndpoint;
  lease: HpkeKeyLease | undefined;
}

/** Where the keys come from, and the roots that must have signed them. */
interface Trust {
  readonly endpoint: string;
  readonly roots: TrustedRoots;
}

export function httpTransport(config: Config): Transport {
  const keys = new Map<Service, ServiceKey>();
  let clockGapMs = 0;

  async function keyOf(service: Service, { endpoint, roots }: Trust, signal: AbortSignal): Promise<ServiceKey> {
    let key = keys.get(service);
    // On Workers, a request cannot wait for the connection of another request: only a key that arrived is shared.
    if (key === undefined || (onWorkers() && key.lease?.valid() !== true)) {
      const url = `${endpoint}/${service}/v1/hpke`;
      const source = new HpkeEndpoint(url, { fetch: platformFetch, trustedRoots: [roots.text] });
      key = { source, lease: undefined };
      keys.set(service, key);
    }
    key.lease = await key.source.getKey(signal);
    return key;
  }

  return {
    async send(service, request, signal) {
      let trust: Trust | undefined;
      try {
        // Before the exchange, so that a wrong setting sends nothing. Reading the roots starts the encryption.
        const agentId = config.agentId();
        trust = { endpoint: config.endpoint(), roots: await config.trustedRoots() };
        for (let last = false; ; last = true) {
          const [token, key] = await Promise.all([config.credentials.get(signal), keyOf(service, trust, signal)]);
          // The service account supplied with an Agent has the ID of this Agent.
          const target = { tenantId: token.tenantId, agentId: agentId ?? token.identityId };
          const { method, path, body, lastEventId } = request(target);
          const headers = {
            "user-agent": USER_AGENT,
            ...(body !== undefined && { "content-type": "application/json" }),
            ...(lastEventId !== undefined && { "last-event-id": lastEventId }),
          };
          // One for each call: the credential is a value of the call, so a renewal never disturbs an open stream. Never
          // closed: that would cut the stream that the caller still reads.
          const protectedFetch = createHpkeFetch({
            endpoint: key.source,
            psk: new TextEncoder().encode(token.psk),
            pskId: fromHex(token.pskId),
          });
          try {
            const url = trust.endpoint + path;
            const response = await protectedFetch(url, { method, headers, body: bytesOf(body), signal });
            const gapMs = gapOf(response);
            if (!Number.isNaN(gapMs)) clockGapMs = gapMs;
            if (last || !refusesCredential(response) || !config.credentials.refused(token.pskId)) return response;
          } catch (error) {
            if (last || !isUnopened(error)) throw error;
            // Another call may have replaced each of them already.
            if (keys.get(service) === key) keys.delete(service);
            config.credentials.refused(token.pskId);
          }
        }
      } catch (error) {
        signal.throwIfAborted();
        throw transportError(error, trust);
      }
    },
    async put(url, part, signal) {
      try {
        return await fetch(url, { method: "PUT", body: part, credentials: "omit", redirect: "manual", signal });
      } catch (error) {
        signal.throwIfAborted();
        // Bun puts the code of the system on the error, Node on its cause.
        const { code, cause } = error as { code?: string; cause?: { code?: string } };
        // What each of them says of a file of the disk that can no longer be read.
        if (code === "ENOENT" || cause instanceof DOMException) {
          throw new DualeAIError("the file changed, or is gone.", {});
        }
        // What `fetch` throws can hold the address, with which anybody can write the file: only its code goes on.
        const word = code ?? cause?.code;
        throw lost(
          `The file storage of Duale AI could not be reached${word === undefined ? "" : ` (${word})`}.`,
          undefined,
        );
      }
    },
    now: () => Date.now() + clockGapMs,
    close() {
      for (const { source } of keys.values()) source.close();
    },
  };
}

// Requests

/** A request to Duale AI: no cookie, and no redirect followed, since it would carry the token to another address. */
export function platformFetch(input: RequestInfo | URL, init: RequestInit | undefined): Promise<Response> {
  const headers = new Headers(init?.headers);
  // Duale AI does not accept this header from a page of another origin: the browser would block the request.
  if (!isPage()) headers.set("user-agent", USER_AGENT);
  return fetch(input, { ...init, headers, credentials: "omit", redirect: "manual" });
}

function bytesOf(body: JsonValue | undefined): Uint8Array<ArrayBuffer> | null {
  if (body === undefined) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  if (bytes.byteLength <= MAX_REQUEST_BYTES) return bytes;
  const message = `The request has ${bytes.byteLength} bytes, which is too large. ${SEND_LESS}`;
  throw new BusinessError(message, { code: "REQUEST_BODY_TOO_LARGE" });
}

/** A route that asks for a stronger sign-in also answers 401, and a new credential does not repair that. */
function refusesCredential(response: Response): boolean {
  return response.status === 401 && !challenge(response).includes("insufficient_user_authentication");
}
export function challenge(response: Response): string {
  return response.headers.get("www-authenticate") ?? "";
}

export function fromHex(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text.match(/../g) ?? [], (byte) => parseInt(byte, 16));
}

// Failures

/** The public error of any failure of a request. `trust` is undefined until the roots are read. */
function transportError(error: unknown, trust: Trust | undefined): DualeAIError {
  if (error instanceof DualeAIError) return error;
  if (!(error instanceof HpkeError)) return lost("No answer came from Duale AI.", error);
  const refusal = trust === undefined ? undefined : keyRefusal(error, trust.endpoint, trust.roots);
  if (refusal !== undefined) return refusal;
  if (isUnopened(error)) return lost(UNOPENED, error);
  if (error.statusCode !== undefined) return outerFailure(error.statusCode);
  switch (error.code) {
    case "initialization_failed":
      return new ConfigurationError(
        "The encryption of the SDK, which is WebAssembly, could not start. In a page, its content security policy needs 'wasm-unsafe-eval'.",
        { cause: error },
      );
    case "discovery_response":
    case "outer_content_type":
    case "outer_content_encoding":
      return lost(
        'The answer did not come from Duale AI. Check "endpoint", and any proxy or firewall on the way.',
        error,
      );
    default:
      return lost("No answer came from Duale AI.", error);
  }
}

const UNOPENED = "Duale AI could not open an encrypted request.";

/** The credential is revoked, or the key of the service changed. Duale AI does not say which. */
function isUnopened(error: unknown): boolean {
  return error instanceof HpkeError && error.code === "outer_status" && error.statusCode === 422;
}

/** The error of a refusal that comes without a word of Duale AI, from its HTTP status alone. */
export function outerFailure(status: number): DualeAIConnectionError {
  if (status === 429) {
    const message = "Duale AI received too many requests at once from this address.";
    return new DualeAIConnectionError(message, { code: "RATE_LIMIT_EXCEEDED", retryable: true });
  }
  if (status === 408 || status >= 500) return lost(`Duale AI could not answer (HTTP ${status}).`, undefined);
  const message = `The request was refused before Duale AI could read it (HTTP ${status}). Check "endpoint", and any proxy or firewall on the way.`;
  return new DualeAIConnectionError(message, {});
}

/**
 * The refusal of a request by the encryption at Duale AI, which no service read. Undefined for the answer of a service,
 * which always names the type of its content, and for a 500 or a 503 of the encryption, whose status says enough.
 */
export function encryptionRefusal(response: Response, text: string): DualeAIConnectionError | undefined {
  if (response.status === 400 && text.includes(WRONG_DATE)) {
    const gapMs = gapOf(response);
    // Duale AI accepts this clock: the machine slept after it wrote the request, or something on the way kept it. The
    // next try has a new date.
    if (-FURTHEST_AHEAD_MS < gapMs && gapMs < FURTHEST_BEHIND_MS) {
      return lost("An encrypted request arrived too late at Duale AI.", undefined);
    }
    const gap = `${Math.round(Math.abs(gapMs) / 1_000)} s ${gapMs < 0 ? "ahead" : "behind"}`;
    const message = `The clock of this machine is wrong, ${gap}: Duale AI refuses its encrypted requests. Set it, then try again.`;
    return new DualeAIConnectionError(message, {});
  }
  if (response.headers.has("content-type")) return undefined;
  switch (response.status) {
    // Cut on the way: the SDK sends none that is too large.
    case 400:
      return lost(UNOPENED, undefined);
    // It arrived twice, or Duale AI cannot tell that it came once. The next try is another request.
    case 409:
      return lost("Duale AI received a request twice.", undefined);
    // It arrived under the name of another host.
    case 421:
      return outerFailure(421);
    default:
      return undefined;
  }
}

/** How far Duale AI is ahead of this machine. Not a number for an answer without its time. */
function gapOf(response: Response): number {
  return Date.parse(response.headers.get("date") ?? "") - Date.now();
}
