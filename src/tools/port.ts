// The messages between the functions, which run where the developer runs them, and the exchange, which holds the
// connection to Duale AI. The two can be in two threads: what they say is made of plain values.
import {
  BusinessError,
  ConfigurationError,
  DualeAIAuthError,
  DualeAIConnectionError,
  DualeAIError,
} from "../exceptions.js";
import type {
  RegisteredTool,
  ToolHostOffer,
  ToolHostReceipt,
  ToolHostStart,
  ToolHostStop,
  ToolRun,
} from "../models/bridge.types.js";
import type { ThreadPort } from "../runtime.js";
import type { Logger } from "../types.js";
import { isObject } from "../wire.js";

/** Tools that Duale AI may call, for one Task or for every Task of the Agent. */
export interface Wanted {
  /** Names it, for the life of the process. */
  readonly registration: number;
  /** Undefined for the Agent that has the ID of the token's service account. */
  readonly agentId: string | undefined;
  /** Undefined for every Task of the Agent. */
  readonly taskId: string | undefined;
  readonly tools: readonly RegisteredTool[];
}

/** From the functions to the exchange. */
export type ToExchange =
  | { readonly type: "register"; readonly wanted: Wanted }
  /** Without another registration, the connection waits for the next one. */
  | { readonly type: "unregister"; readonly registration: number }
  /** The process can end, or needs the connection no more: it closes, unless something is registered. */
  | { readonly type: "leave" }
  /** How many Tool Calls can start now, and whether the process is about to stop: Duale AI then offers nothing more. */
  | { readonly type: "slots"; readonly free: number; readonly stopping: boolean }
  /** The function of this offer is ready to start. */
  | ({ readonly type: "confirm"; readonly connection: number; readonly registration: number } & ToolRun)
  /**
   * One run is over: `message` is the whole message for Duale AI. `connection` is the one of an offer that was never
   * confirmed, else null.
   */
  | ({
      readonly type: "ended";
      readonly message: Uint8Array<ArrayBuffer>;
      readonly registration: number;
      readonly connection: number | null;
    } & ToolRun);

/** From the exchange to the functions. */
export type ToFunctions =
  /** "How many slots are free?" The answer proves that their thread is not held. */
  | { readonly type: "ask" }
  /** Duale AI took this registration, or took it again. */
  | { readonly type: "accepted"; readonly registration: number; readonly agentId: string }
  /** These registrations are over, for one reason. `sent`: the runs whose result left, and has no receipt. */
  | {
      readonly type: "refused";
      readonly registrations: readonly number[];
      readonly error: PortableError;
      readonly sent: readonly string[];
    }
  /** The Task of this registration ended. */
  | { readonly type: "closed"; readonly registration: number }
  /** `endsAt`: the time limit, by the clock of this process. */
  | {
      readonly type: "offer";
      readonly connection: number;
      readonly endsAt: number;
      readonly offer: ToolHostOffer;
    }
  /** No registration is left, and the connection is closed. */
  | { readonly type: "left" }
  | ToolHostStart
  | ToolHostStop
  | ToolHostReceipt
  | { readonly type: "log"; readonly level: keyof Logger; readonly message: string; readonly error?: PortableError };

/** One side of what joins them. */
export interface Port<Said, Heard> {
  /** `transfer`: bytes that change hands without a copy. */
  readonly post: (message: Said, transfer?: readonly ArrayBuffer[]) => void;
  readonly listen: (run: (message: Heard) => void) => void;
}

/** What names a run in this process. */
export function runKey({ tool_call_id, run }: ToolRun): string {
  return `${tool_call_id}/${run}`;
}

/** One end of a line between two threads. */
export function threadPort<Said, Heard>(line: ThreadPort): Port<Said, Heard> {
  return {
    post(message, transfer) {
      line.postMessage(message, transfer);
    },
    listen(run) {
      line.on("message", (message) => {
        run(message as Heard);
      });
    },
  };
}

/** Both sides inside one thread. A message comes in a later turn, in its order, as between two threads. */
export function linkedPorts(): [functions: Port<ToExchange, ToFunctions>, exchange: Port<ToFunctions, ToExchange>] {
  const [toExchange, toFunctions] = [pipe<ToExchange>(), pipe<ToFunctions>()];
  return [
    { post: toExchange.post, listen: toFunctions.listen },
    { post: toFunctions.post, listen: toExchange.listen },
  ];
}
function pipe<Message>(): Port<Message, Message> {
  const { promise, resolve } = Promise.withResolvers<(message: Message) => void>();
  return {
    post(message) {
      void promise.then((run) => {
        run(message);
      });
    },
    listen: resolve,
  };
}

// Errors

/** An error as it travels from one thread to another, which keeps neither its class nor its own fields. */
export interface PortableError {
  readonly name: string;
  readonly message: string;
  readonly facts: ConstructorParameters<typeof DualeAIError>[1];
}
/** Those that the exchange can meet, by the name that the error carries. */
const KNOWN = { DualeAIError, DualeAIAuthError, BusinessError, DualeAIConnectionError, ConfigurationError };

export function packError(error: DualeAIError): PortableError {
  const { name, message, code, retryable, traceId, problemDetails, cause } = error;
  const why = isObject(cause) && "message" in cause ? String(cause.message) : undefined;
  return {
    name,
    message,
    facts: { code, retryable, traceId, problemDetails, ...(why !== undefined && { cause: why }) },
  };
}
export function unpackError({ name, message, facts }: PortableError): DualeAIError {
  const Type = Object.entries(KNOWN).find(([known]) => known === name)?.[1] ?? DualeAIError;
  return new Type(message, facts);
}
