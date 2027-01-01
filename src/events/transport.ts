import { DualeAIConnectionError } from "../exceptions.js";
import type { JsonValue } from "../types.js";

/** The services that take encrypted requests, each by its public path. */
export type Service = "http-bridge" | "libraries" | "analytics";

export interface OutgoingRequest {
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  /** With its query. */
  readonly path: string;
  readonly body?: JsonValue | undefined;
  readonly lastEventId?: string | undefined;
}

/** Where the requests of an SDK go: the Tenant of its credential, and the Agent that does its Tasks. */
export interface Target {
  readonly tenantId: string;
  readonly agentId: string;
}

/** The path of the Tasks of the Agent. */
export function tasksPath({ tenantId, agentId }: Target): string {
  return `/v1/hpke/tenants/${tenantId}/agents/${agentId}/tasks`;
}

/** The error of a request that had no answer: sent again later, it can succeed. */
export function lost(message: string, cause: unknown): DualeAIConnectionError {
  return new DualeAIConnectionError(message, { retryable: true, cause });
}

/** Nothing came back at all. `reason` is the word of the system, or what this side saw, such as no answer in 3 s. */
export function unreachable(origin: string, reason: string, cause: unknown): DualeAIConnectionError {
  const check = "Check this address, the network, and any proxy or firewall on the way.";
  // Bun gives a whole sentence.
  const word = reason.replace(/[.?!]+$/, "");
  const message = `Duale AI cannot be reached at ${origin}: ${word}. ${check}`;
  return lost(message, cause);
}

/** What came is not in the form of Duale AI, such as the page of a hotel network. */
export function foreignAnswer(cause: unknown): DualeAIConnectionError {
  const check = 'Check "endpoint", and any proxy or firewall on the way.';
  return lost(`The answer did not come from Duale AI. ${check}`, cause);
}

/** What to do about a request that is too large. */
export const SEND_LESS = 'Send large content as "files", and return less from a Tool.';

/** All the requests of the SDK. The real one encrypts, the one of `dualeai/testing` answers from memory. */
export interface Transport {
  /** Gets the key and the credential that the next request needs. Throws what would fail it. */
  prepare(service: Service, signal: AbortSignal): Promise<void>;
  /**
   * Gives the answer, whatever its status. Renews a refused credential once by itself. Throws
   * `signal.reason` after an abort, else a `DualeAIError`.
   */
  send(service: Service, request: (target: Target) => OutgoingRequest, signal: AbortSignal): Promise<Response>;
  /** Sends one part of a file to the address that Duale AI signed. Never quotes that address in an error. */
  put(url: string, part: Blob, signal: AbortSignal): Promise<Response>;
  /** Ends the request of a key that still runs, and forgets the keys. No call comes after it. */
  close(): void;
}
