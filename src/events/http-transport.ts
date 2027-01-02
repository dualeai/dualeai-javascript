// Sends every request to Duale AI and to its file storage, and opens the WebSocket of a host. What a service reads
// travels inside the encryption (HPKE, RFC 9180), so that whoever stands on the way sees neither its path nor its
// content. Files, and the exchange of the credential (`platform-token.ts`), use HTTPS alone.
import { createHpkeFetch, createHpkeWebSocket, HpkeEndpoint, HpkeError } from "#hpke-http";
import type { HpkeClientConfiguration, HpkeErrorEvent, HpkeKeyLease } from "#hpke-http";
import type { Config } from "../config.js";
import { BusinessError, DualeAIConnectionError, DualeAIError } from "../exceptions.js";
import type { PlatformToken } from "../platform-token.js";
import { isPage, nextTurn, onWorkers, webSocketWith } from "../runtime.js";
import { keyRefusal } from "../trusted-roots.js";
import type { TrustedRoots } from "../trusted-roots.js";
import type { JsonValue } from "../types.js";
import { VERSION } from "../version.js";
import { isObject } from "../wire.js";
import { foreignAnswer, lost, SEND_LESS, unreachable } from "./transport.js";
import type { Service, Target, Transport } from "./transport.js";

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

/** Where the keys of the services come from, and the roots that must have signed them. */
export interface Trust {
  readonly endpoint: string;
  readonly roots: TrustedRoots;
}

/** The public keys of the services that arrived, each while its record allows, by `keyName()`. */
export type ServiceKeys = Map<string, { readonly source: HpkeEndpoint; readonly lease: HpkeKeyLease }>;

/** Another SDK object can trust other roots. */
function keyName(service: Service, { endpoint, roots }: Trust): string {
  return JSON.stringify([endpoint, service, roots.fingerprints]);
}

/** The transport of the network, with what only a host uses. */
export interface HttpTransport extends Transport {
  /** Opens a WebSocket as `send()` sends a request. `signal` ends the opening, and never the open socket. */
  connect(service: Service, path: (target: Target) => string, signal: AbortSignal): Promise<Opening>;
}
/** How an opening ended, and the credential that it used. */
interface Opening {
  readonly token: PlatformToken;
  /** The open WebSocket, or the refusal of the service. Null when nobody answered: no runtime says why. */
  readonly answer: WebSocket | Response | null;
}

export function httpTransport(config: Pick<Config, "trust" | "agentId" | "credentials">): HttpTransport {
  /** The keys on their way, for this SDK object alone: `close()` ends their requests. */
  const coming = new Map<Service, HpkeEndpoint>();

  async function keyOf(service: Service, trust: Trust, signal: AbortSignal): Promise<HpkeEndpoint> {
    const keys = config.credentials.keys();
    const name = keyName(service, trust);
    const known = keys.get(name);
    if (known?.lease.valid()) return known.source;
    let source = coming.get(service);
    // On Workers, a request cannot wait for the connection of another request: only a key that arrived is shared.
    if (source === undefined || onWorkers()) {
      const webSocket = webSocketWith({ "user-agent": USER_AGENT });
      source = new HpkeEndpoint(`${trust.endpoint}/${service}/v1/hpke`, {
        trustedRoots: [trust.roots.text],
        fetch: endpointFetch,
        ...(webSocket !== undefined && { webSocket }),
      });
      coming.set(service, source);
    }
    const lease = await source.getKey(signal);
    // Once, and never one that `close()` closed: no other SDK object could use it.
    if (coming.get(service) === source) {
      coming.delete(service);
      keys.set(name, { source, lease });
    }
    return source;
  }

  const doorOf = (service: Service, trust: Trust, signal: AbortSignal) =>
    Promise.all([config.credentials.get(signal), keyOf(service, trust, signal)]);

  /** Does `work` with the credential and the key that hold, and once more with new ones when Duale AI refuses them. */
  async function enter<T extends WebSocket | Response | null>(
    service: Service,
    signal: AbortSignal,
    work: (client: HpkeClientConfiguration, target: Target, endpoint: string) => Promise<T>,
  ): Promise<{ readonly token: PlatformToken; readonly answer: T }> {
    // Before the exchange, so that a wrong setting sends nothing.
    const agentId = config.agentId();
    const trust = await config.trust();
    try {
      for (let last = false; ; last = true) {
        const [token, source] = await doorOf(service, trust, signal);
        await ownTurn();
        // One for each call: the credential is a value of the call, so a renewal never disturbs an open stream.
        const client = {
          endpoint: source,
          psk: new TextEncoder().encode(token.psk),
          pskId: fromHex(token.pskId),
        };
        // The service account supplied with an Agent has the ID of this Agent.
        const target = { tenantId: token.tenantId, agentId: agentId ?? token.identityId };
        try {
          const answer = await work(client, target, trust.endpoint);
          if (last || !refusesCredential(answer) || !config.credentials.refused(token.pskId)) return { token, answer };
        } catch (error) {
          if (last || !isUnopened(error)) throw error;
          // Another call may have replaced each of them already.
          const [keys, name] = [config.credentials.keys(), keyName(service, trust)];
          if (keys.get(name)?.source === source) keys.delete(name);
          config.credentials.refused(token.pskId);
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      throw transportError(error, trust);
    }
  }

  return {
    async prepare(service, signal) {
      config.agentId();
      await doorOf(service, await config.trust(), signal);
    },
    async send(service, request, signal) {
      const { answer } = await enter(service, signal, (client, target, endpoint) => {
        const { method, path, body, lastEventId } = request(target);
        const headers = {
          "user-agent": USER_AGENT,
          ...(body !== undefined && { "content-type": "application/json" }),
          ...(lastEventId !== undefined && { "last-event-id": lastEventId }),
        };
        // Never closed: that would cut the stream that the caller still reads.
        return createHpkeFetch(client)(endpoint + path, { method, headers, body: bytesOf(body), signal });
      });
      return answer;
    },
    connect: (service, path, signal) =>
      enter(service, signal, (client, target, endpoint) => {
        const ProtectedWebSocket = createHpkeWebSocket(client);
        const url = endpoint.replace(/^https/, "wss") + path(target);
        return opened(new ProtectedWebSocket(url, { headers: { "user-agent": USER_AGENT } }), signal);
      }),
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
    close() {
      for (const source of coming.values()) source.close();
      coming.clear();
    },
  };
}

/** Ends with the turn of the last call that asked for one. */
let turns: Promise<void> = Promise.resolve();
/**
 * To encrypt a request holds the thread. The calls of one moment take turns, so that each request leaves before the next
 * one is encrypted, and the process does its other work in between.
 */
function ownTurn(): Promise<void> {
  // On Workers, a request cannot wait for another request. A page in the background has one timer a second.
  if (onWorkers() || isPage()) return Promise.resolve();
  const mine = turns;
  turns = mine.then(() => new Promise(nextTurn));
  return mine;
}

// Requests

/** A request to Duale AI: no cookie, and no redirect followed, since it would carry the token to another address. */
export async function platformFetch(input: RequestInfo | URL, init: RequestInit | undefined): Promise<Response> {
  const headers = new Headers(init?.headers);
  // Duale AI does not accept this header from a page of another origin: the browser would block the request.
  if (!isPage()) headers.set("user-agent", USER_AGENT);
  try {
    // TODO: a kept connection that died without a word, as when a laptop slept, holds a request for `callMs`. On Node, the
    // next try over HTTP/2 can take the same one, and wait as long again.
    return await fetch(input, { ...init, headers, credentials: "omit", redirect: "manual" });
  } catch (error) {
    init?.signal?.throwIfAborted();
    const { origin } = new URL(input instanceof Request ? input.url : input);
    throw unreachable(origin, systemWord(error), error);
  }
}
/** The deepest cause names the machine and the reason, such as `getaddrinfo ENOTFOUND api.example.com`. */
function systemWord(error: unknown): string {
  let word = "no answer";
  let next: unknown = error;
  while (isObject(next)) {
    const { message, code, cause, errors } = next as {
      message?: string;
      code?: string;
      cause?: unknown;
      errors?: unknown[];
    };
    // Node gives several addresses that all fail an error without a message.
    word = [message, code].find(Boolean) ?? word;
    next = cause ?? errors?.[0];
  }
  return word;
}
/** For the encryption, which keeps only the status of a refusal: this one can also say how long to wait. */
async function endpointFetch(input: RequestInfo | URL, init: RequestInit | undefined): Promise<Response> {
  const response = await platformFetch(input, init);
  if (response.status === 429) throw refusedOutside(response);
  return response;
}

/** The answer to an opening, as `Opening` gives it. */
function opened(socket: WebSocket, signal: AbortSignal): Promise<WebSocket | Response | null> {
  const { promise, resolve, reject } = Promise.withResolvers<WebSocket | Response | null>();
  const giveUp = (): void => {
    socket.close();
  };
  signal.addEventListener("abort", giveUp);
  socket.addEventListener("open", () => {
    signal.removeEventListener("abort", giveUp);
    resolve(socket);
  });
  socket.addEventListener("error", (event) => {
    const { error } = event as Event & Pick<HpkeErrorEvent, "error">;
    // The first is what `close()` gives, or the class of the platform.
    if (error instanceof DOMException || (error instanceof HpkeError && error.code === "network_error")) resolve(null);
    else if (error instanceof HpkeError && error.response !== undefined) resolve(error.response);
    // A message comes whole or not at all: this one was never of Duale AI.
    else if (error instanceof HpkeError && UNREADABLE.has(error.code)) reject(foreignAnswer(error));
    else reject(error);
  });
  return promise;
}
const UNREADABLE: ReadonlySet<string> = new Set(["malformed_envelope", "authentication_failed"]);

function bytesOf(body: JsonValue | undefined): Uint8Array<ArrayBuffer> | null {
  if (body === undefined) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  if (bytes.byteLength <= MAX_REQUEST_BYTES) return bytes;
  const message = `The request has ${bytes.byteLength} bytes, which is too large. ${SEND_LESS}`;
  throw new BusinessError(message, { code: "REQUEST_BODY_TOO_LARGE" });
}

/** A route that asks for a stronger sign-in also answers 401, and a new credential does not repair that. */
function refusesCredential(answer: WebSocket | Response | null): boolean {
  if (!(answer instanceof Response) || answer.status !== 401) return false;
  return !challenge(answer).includes("insufficient_user_authentication");
}
export function challenge(response: Response): string {
  return response.headers.get("www-authenticate") ?? "";
}

export function fromHex(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text.match(/../g) ?? [], (byte) => parseInt(byte, 16));
}

// Failures

/** The public error of any failure of a request to `trust.endpoint`. */
export function transportError(error: unknown, trust: Trust): DualeAIError {
  if (error instanceof DualeAIError) return error;
  if (!(error instanceof HpkeError)) return lost("No answer came from Duale AI.", error);
  // Of `endpointFetch()`.
  if (error.cause instanceof DualeAIError) return error.cause;
  const refusal = keyRefusal(error, trust.endpoint, trust.roots);
  if (refusal !== undefined) return refusal;
  if (isUnopened(error)) return lost(UNOPENED, error);
  const status = outerStatus(error);
  if (status !== undefined) return outerFailure(status, null);
  switch (error.code) {
    case "discovery_response":
    case "outer_content_type":
    case "outer_content_encoding":
    case "outer_subprotocol":
      return foreignAnswer(error);
    default:
      return lost("No answer came from Duale AI.", error);
  }
}

const UNOPENED = "Duale AI could not open an encrypted request.";

/** The credential is revoked, or the key of the service changed. Duale AI does not say which. */
function isUnopened(error: unknown): boolean {
  if (!(error instanceof HpkeError) || error.code === "discovery_status") return false;
  return outerStatus(error) === 422;
}
/** The HTTP status of a refusal outside the encryption. For a WebSocket, "Socket" in `PROTOCOL.md` gives its code. */
function outerStatus({ code, statusCode, closeCode }: HpkeError): number | undefined {
  if (code !== "outer_closed" || closeCode === undefined) return statusCode;
  return closeCode === 1011 ? 503 : closeCode - 4_000;
}

/** The meaning of an HTTP answer outside the encryption: from the edge of Duale AI, or from something on the way. */
export function refusedOutside({ status, headers }: Response): DualeAIConnectionError {
  return outerFailure(status, headers.get("retry-after"));
}
function outerFailure(status: number, retryAfter: string | null): DualeAIConnectionError {
  if (status === 429) return new CrowdedError(retryAfter);
  if (status === 408 || status >= 500) return lost(`Duale AI could not answer (HTTP ${status}).`, undefined);
  const message = `The request was refused before Duale AI could read it (HTTP ${status}). Check "endpoint", and any proxy or firewall on the way.`;
  return new DualeAIConnectionError(message, {});
}

/** The edge of Duale AI got too many requests at once. */
export class CrowdedError extends DualeAIConnectionError {
  /**
   * How long it asks to wait, or 0. Something on the way can write anything there. A date is not read: a wrong clock would
   * misread it.
   */
  // TODO: only a host reads it. Any other call waits `crowdedWaitMs`, whatever this asks, while the Python SDK reads it on
  // the exchange of the token.
  readonly askedSeconds: number;

  constructor(retryAfter: string | null) {
    const message = "Duale AI received too many requests at once from this address.";
    super(message, { code: "RATE_LIMIT_EXCEEDED", retryable: true });
    this.askedSeconds = /^\d{1,9}$/.test(retryAfter ?? "") ? Number(retryAfter) : 0;
  }
}

/** Duale AI refuses an encrypted request whose time is too far from its own. */
export class ClockError extends DualeAIConnectionError {}

/**
 * The refusal of a request by the encryption at Duale AI, which no service read. Undefined for the answer of a service,
 * which always names the type of its content, and for a 500 or a 503 of the encryption, whose status says enough.
 */
export function encryptionRefusal(response: Response, text: string): DualeAIConnectionError | undefined {
  if (response.status === 400 && text.includes(WRONG_DATE)) {
    const gapMs = Date.parse(response.headers.get("date") ?? "") - Date.now();
    // Duale AI accepts this clock: the machine slept after it wrote the request, or something on the way kept it. The
    // next try has a new date.
    if (-FURTHEST_AHEAD_MS < gapMs && gapMs < FURTHEST_BEHIND_MS) {
      return lost("An encrypted request arrived too late at Duale AI.", undefined);
    }
    const gap = `${Math.round(Math.abs(gapMs) / 1_000)} s ${gapMs < 0 ? "ahead" : "behind"}`;
    const message = `The clock of this machine is wrong, ${gap}: Duale AI refuses its encrypted requests. Set it, then try again.`;
    return new ClockError(message, {});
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
      return outerFailure(421, null);
    default:
      return undefined;
  }
}
