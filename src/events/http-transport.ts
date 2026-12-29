// Sends every request to Duale AI and to its file storage. What a service reads travels inside an encrypted request
// (HPKE, RFC 9180), so that whoever stands on the way sees neither its path nor its content. Files, and the exchange of
// the credential (`platform-token.ts`), use HTTPS alone.
import {
  createHpkeFetch,
  DiscoveredEndpoint,
  FetchTransportError,
  InitializationError,
  RESPONSE_MEDIA_TYPE,
} from "@dualeai/hpke-http/browser";
import type { DiscoveredKeyLease } from "@dualeai/hpke-http/browser";
import type { Config } from "../config.js";
import { BusinessError, ConfigurationError, DualeAIConnectionError, DualeAIError } from "../exceptions.js";
import { isPage, onWorkers } from "../runtime.js";
import { keyRefusal } from "../trusted-roots.js";
import type { TrustedRoots } from "../trusted-roots.js";
import type { JsonValue } from "../types.js";
import { VERSION } from "../version.js";
import { lost, SEND_LESS } from "./transport.js";
import type { Service, Transport } from "./transport.js";

/** Above it, the encryption answers as for a revoked credential. A service that accepts less answers 413. */
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

/** The public key of one service, while its record allows. */
interface ServiceKey {
  readonly source: DiscoveredEndpoint;
  lease: DiscoveredKeyLease | undefined;
}

/** The service could not open the request: the credential is revoked, or its own key changed. It does not say which. */
class UnopenedRequestError extends DualeAIConnectionError {}

/** Where the keys come from, and the roots that must have signed them. */
interface Trust {
  readonly endpoint: string;
  readonly roots: TrustedRoots;
}

export function httpTransport(config: Config): Transport {
  // TODO: unlike the Python SDK, `sdk.close()` closes no key source: a pending key GET runs on until its time limit.
  const keys = new Map<Service, ServiceKey>();
  let clockGapMs = 0;

  /** Gets a key, or sends the encrypted request. A refusal is read here: the encryption library keeps only its status. */
  async function serviceFetch(input: RequestInfo | URL, init: RequestInit | undefined): Promise<Response> {
    const response = await platformFetch(input, init);
    if (init?.method !== "POST") return response;
    const gapMs = Date.parse(response.headers.get("date") ?? "") - Date.now();
    // Only an encrypted answer comes from Duale AI for sure: a proxy that answers in its place has a clock of its own.
    // The header has whole seconds: this time can be one second late, never ahead. A page cannot read it.
    if (response.headers.get("content-type") === RESPONSE_MEDIA_TYPE && !Number.isNaN(gapMs)) clockGapMs = gapMs;
    if (response.status === 200) return response;
    if (response.status === 400) {
      throw new UnopenedRequestError("Duale AI could not open an encrypted request.", { retryable: true });
    }
    if (response.status === 409) {
      const reason = await response.text();
      // Something on the way sent the request twice. The next try is another request.
      if (reason.includes("replay")) throw lost("Duale AI received a request twice.", undefined);
      throw clockError(gapMs);
    }
    throw outerFailure(response.status);
  }

  async function keyOf(service: Service, { endpoint, roots }: Trust, signal: AbortSignal): Promise<ServiceKey> {
    let key = keys.get(service);
    // On Workers, a request cannot wait for the connection of another request: only a key that arrived is shared.
    if (key === undefined || (onWorkers() && key.lease?.valid() !== true)) {
      const url = `${endpoint}/${service}/v1/hpke`;
      const source = new DiscoveredEndpoint(url, { fetch: serviceFetch, trustedRoots: [roots.text] });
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
            ...(body !== undefined && { "content-type": "application/json" }),
            ...(lastEventId !== undefined && { "last-event-id": lastEventId }),
          };
          // One for each call: the credential is a value of the call, so a renewal never disturbs an open stream.
          const protectedFetch = createHpkeFetch({
            key: key.source,
            psk: new TextEncoder().encode(token.psk),
            pskId: fromHex(token.pskId),
          });
          try {
            const url = config.endpoint() + path;
            const response = await protectedFetch(url, { method, headers, body: bytesOf(body), signal });
            if (last || !refusesCredential(response) || !config.credentials.refused(token.pskId)) return response;
          } catch (error) {
            const unopened = error instanceof FetchTransportError && error.cause instanceof UnopenedRequestError;
            if (last || !unopened) throw error;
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
  };
}

// Requests

/** A request to Duale AI: no cookie, and no redirect followed, since it would carry the token to another address. */
export function platformFetch(input: RequestInfo | URL, init: RequestInit | undefined): Promise<Response> {
  const headers = new Headers(init?.headers);
  // Duale AI does not accept this header from a page of another origin: the browser would block the request.
  if (!isPage()) headers.set("user-agent", `dualeai-js/${VERSION}`);
  return fetch(input, { ...init, headers, credentials: "omit", redirect: "manual" });
}

function bytesOf(body: JsonValue | undefined): Uint8Array<ArrayBuffer> | null {
  if (body === undefined) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  if (bytes.byteLength <= MAX_REQUEST_BYTES) return bytes;
  throw new BusinessError(`The request has ${bytes.byteLength} bytes, which is too large. ${SEND_LESS}`, {});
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
  if (error instanceof InitializationError) {
    const message =
      "The encryption of the SDK, which is WebAssembly, could not start. In a page, its content security policy needs 'wasm-unsafe-eval'.";
    return new ConfigurationError(message, { cause: error });
  }
  if (error instanceof FetchTransportError) {
    if (error.cause instanceof DualeAIError) return error.cause;
    const refusal = trust === undefined ? undefined : keyRefusal(error, trust.endpoint, trust.roots);
    if (refusal !== undefined) return refusal;
    if (error.statusCode !== undefined) return outerFailure(error.statusCode);
  }
  return lost("No answer came from Duale AI.", error);
}

/** The meaning of an HTTP answer outside the encryption: from the edge of Duale AI, or from something on the way. */
export function outerFailure(status: number): DualeAIConnectionError {
  if (status === 429) {
    const message = "Duale AI received too many requests at once from this address.";
    return new DualeAIConnectionError(message, { code: "RATE_LIMIT_EXCEEDED", retryable: true });
  }
  if (status === 408 || status >= 500) return lost(`Duale AI could not answer (HTTP ${status}).`, undefined);
  const message = `The request was refused before Duale AI could read it (HTTP ${status}). Check "endpoint", and any proxy or firewall on the way.`;
  return new DualeAIConnectionError(message, {});
}

/** `gapMs`: how far Duale AI is ahead. Not a number in a page. */
function clockError(gapMs: number): DualeAIConnectionError {
  const seconds = Math.round(Math.abs(gapMs) / 1_000);
  const gap = Number.isNaN(gapMs) ? "" : `, ${seconds} s ${gapMs < 0 ? "ahead" : "behind"}`;
  const message = `The clock of this machine is wrong${gap}: Duale AI refuses its encrypted requests. Set it, then try again.`;
  return new DualeAIConnectionError(message, {});
}
