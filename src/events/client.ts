// One call with its retries, one reading of a Task, and the error that the caller gets.
import type { Context } from "../context.js";
import {
  BusinessError,
  ConfigurationError,
  DualeAIAuthError,
  DualeAIConnectionError,
  DualeAIError,
  TaskFailedError,
} from "../exceptions.js";
import type { ProblemDetails } from "../exceptions.js";
import type { BridgeSSEEvent, BridgeTaskErrorResponse } from "../models/bridge.types.js";
import { bridgeBridgeSSEEventSchema } from "../models/bridge.zod.js";
import type { ProblemDetails as ProblemDetailsWire } from "../models/problem-details.types.js";
import { problemDetailsSchema } from "../models/problem-details.zod.js";
import { readWire, readWireAround, unreadable } from "../wire.js";
import { encryptionRefusal } from "./http-transport.js";
import { lost, SEND_LESS, tasksPath } from "./transport.js";
import type { OutgoingRequest, Service, Target } from "./transport.js";

type TaskEvent = BridgeSSEEvent["data"];

/** The event that ends a Task. */
export type TaskEnd = Extract<TaskEvent, { type: "task.completed" | "task.error" | "task.stopped" }>;

export function isTaskEnd(event: TaskEvent): event is TaskEnd {
  return event.type === "task.completed" || event.type === "task.error" || event.type === "task.stopped";
}

/** The events that this version knows. */
const EVENTS = bridgeBridgeSSEEventSchema.shape.data.options;

// Calls

/** Who waits for a piece of work. */
export interface Waiter {
  /** Put on every error. */
  readonly taskId: string | null;
  readonly signal: AbortSignal | undefined;
}
export interface CallSettings<T> extends Waiter {
  /** Null when the answer has no body. */
  readonly read: ((value: unknown) => T) | null;
}

/** Sent again when the failure can pass: each request of the SDK does one thing, even when it arrives twice. */
export function call<T>(
  context: Context,
  service: Service,
  request: (target: Target) => OutgoingRequest,
  settings: CallSettings<T>,
): Promise<T> {
  return attempt(context, settings, async (once) => {
    once.within(context.timing.callMs);
    const response = await context.transport.send(service, request, once.signal);
    const text = await response.text().catch(connectionLost);
    // The files of a Task go to the folder of its Agent.
    const namesAgent = service === "http-bridge" || settings.taskId !== null;
    if (!response.ok) throw refusal(response, text, namesAgent);
    // The caller that gives no `read` asks for no value.
    return settings.read === null ? (undefined as T) : settings.read(parseJson(text, "it"));
  });
}

/** One try. Its signal ends with it, so that it leaves no connection. */
interface Try {
  readonly signal: AbortSignal;
  /** Ends this try when it is not called again within `ms`. */
  within(ms: number): void;
  /** It works: the failures before it no longer count. */
  progress(): void;
}

/** Tries `work` until it succeeds, fails too often in a row, or fails in a way that no try repairs. */
export async function attempt<T>(
  context: Context,
  { taskId, signal }: Waiter,
  work: (once: Try) => Promise<T>,
): Promise<T> {
  const { log, timing } = context;
  const ended = eitherSignal(context.closed, signal);
  let failures = 0;
  let error: DualeAIError;
  for (;;) {
    const own = new AbortController();
    const once = AbortSignal.any([ended, own.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      ended.throwIfAborted();
      return await work({
        signal: once,
        within(ms) {
          clearTimeout(timer);
          timer = setTimeout(() => {
            own.abort(lost(`Duale AI did not answer within ${ms / 1_000} s.`, undefined));
          }, ms);
        },
        progress() {
          failures = 0;
        },
      });
    } catch (caught) {
      signal?.throwIfAborted();
      error = publicError(once.aborted ? once.reason : caught, taskId);
      failures += 1;
      if (context.closed.aborted || !error.retryable || failures >= timing.attempts) throw error;
    } finally {
      clearTimeout(timer);
      own.abort();
    }

    const seconds = error.problemDetails?.retryAfterSeconds ?? null;
    const asked = seconds !== null ? seconds * 1_000 : error.code === TOO_MANY_REQUESTS ? timing.crowdedWaitMs : 0;
    if (asked > LONGEST_WAIT_MS) throw error;
    // TODO: after the first connection that was cut, wait nothing. A place that freezes the process between two requests,
    // such as AWS Lambda, forgets its connections, and only the next request finds out: it then waits for a service that
    // works. The documentation promises at least 1 s between two tries, so it must change at the same time.
    // The random part spreads the calls that failed together.
    const usual = Math.min(timing.firstWaitMs * 2 ** (failures - 1), timing.lastWaitMs);
    const ms = Math.max(asked, usual) + Math.random() * timing.firstWaitMs;
    log.info(`${error.message} The SDK tries again.`, { waitMs: Math.round(ms), taskId });
    // After an abort, the next try gives its reason.
    await wait(ms, ended).catch(() => undefined);
  }
}

/** Something on the way can keep an answer open after the event that ends the Task: the result does not wait for it. */
const ANSWER_END_MS = 100;
/** A longer wait asked by Duale AI becomes an error that says how long. */
const LONGEST_WAIT_MS = 60_000;

/**
 * Reads a Task from its first event, and gives the one that ended it. When the connection is lost, another one goes on
 * after the last event that came. `onEvent` gets every event but the last one, in order.
 */
export function followTask(
  context: Context,
  waiter: Waiter & { readonly taskId: string },
  onEvent: (event: Exclude<TaskEvent, TaskEnd>) => void,
): Promise<TaskEnd> {
  const { silenceMs } = context.timing;
  let lastEventId: string | undefined;
  return attempt(context, waiter, async (once) => {
    once.within(silenceMs);
    const response = await context.transport.send(
      "http-bridge",
      (target) => ({ method: "GET", path: `${tasksPath(target)}/${waiter.taskId}`, lastEventId }),
      once.signal,
    );
    if (!response.ok) throw refusal(response, await response.text().catch(connectionLost), true);
    if (response.body === null) return connectionLost(undefined);
    // Not `for await`: Safari before 27 cannot read a stream that way.
    const parts = response.body.getReader();
    const decoder = new TextDecoder();
    // A long event comes in several parts, which can cut a character.
    let rest = "";
    for (;;) {
      const { done, value } = await parts.read().catch(connectionLost);
      if (done) return connectionLost(undefined);
      once.within(silenceMs);
      const blocks = (rest + decoder.decode(value, { stream: true })).split("\n\n");
      rest = blocks.pop() ?? "";
      for (const block of blocks) {
        // This one opens the stream. Any other, an event or a sign of life, says that the connection works.
        if (!block.startsWith("retry:")) once.progress();
        const lines = block.split("\n");
        lastEventId = fieldOf(lines, "id") ?? lastEventId;
        const type = fieldOf(lines, "event") ?? "";
        const schema = EVENTS.find((one) => one.shape.type.value === type);
        // A sign of life, or an event of a later version.
        if (schema === undefined) continue;
        const json = parseJson(fieldOf(lines, "data") ?? "", type);
        const event = readWireAround<TaskEvent>(schema, json, type, ["result", "validated_data"]);
        if (!isTaskEnd(event)) {
          onEvent(event);
          continue;
        }
        // The answer ends right behind. Over HTTP/1.1, its connection serves the next request only when it was read whole.
        await settlesWithin(
          parts.read().catch(() => undefined),
          ANSWER_END_MS,
        );
        return event;
      }
    }
  });
}

/** One field of a block of server-sent events. The encryption ends each line with "\n" alone. */
function fieldOf(lines: readonly string[], name: "id" | "event" | "data"): string | undefined {
  const line = lines.find((line) => line.startsWith(`${name}:`));
  return line?.slice(name.length + 1).trim();
}

// Failures

const TOO_MANY_REQUESTS = "RATE_LIMIT_EXCEEDED";

/** The error of a Task that ended with `task.error`. */
export function taskFailure({ data }: BridgeTaskErrorResponse, taskId: string): TaskFailedError {
  return new TaskFailedError(`The Task failed. ${explanation(data)}`, {
    code: data.error_code,
    retryable: data.retryable === true,
    taskId,
    traceId: data.trace_id ?? null,
    problemDetails: publicDetails(data),
  });
}

/** The error of an encrypted answer that is not a success. */
export function refusal(response: Response, text: string, namesAgent: boolean): DualeAIError {
  return encryptionRefusal(response, text) ?? (namesAgent ? agentError : answerError)(response.status, problemOf(text));
}

/** What Duale AI says of a refusal. Null when it says nothing, or something that the schema refuses. */
export function problemOf(text: string): ProblemDetailsWire | null {
  try {
    return readWire(problemDetailsSchema, JSON.parse(text), "it");
  } catch {
    // The status says enough to choose the error.
    return null;
  }
}

/** The error of an answer that is not a success. */
export function answerError(status: number, problem: ProblemDetailsWire | null): DualeAIError {
  const [Type, sentence] = answerMeaning(status);
  const bare = status === 413 ? `It is too large (HTTP 413). ${SEND_LESS}` : `HTTP ${status}.`;
  return new Type(`${sentence} ${problem === null ? bare : explanation(problem)}`, {
    code: problem?.error_code ?? (status === 429 ? TOO_MANY_REQUESTS : null),
    // A 429 passes with time, even when the answer says that it is not retryable.
    retryable: status === 429 || (problem?.retryable ?? status >= 500),
    traceId: problem?.trace_id ?? null,
    problemDetails: problem === null ? null : publicDetails(problem),
  });
}
/** A refused request, and a refused Task in the answer to a list, read alike. */
export const REFUSED = "Duale AI refused the token or a permission.";

function answerMeaning(status: number): [typeof DualeAIError, string] {
  if (status === 401 || status === 403) return [DualeAIAuthError, REFUSED];
  // The request itself is right, so this is no BusinessError.
  if (status === 429) return [DualeAIConnectionError, "Duale AI received too many requests at once."];
  if (status >= 400 && status < 500) return [BusinessError, "Duale AI refused the request."];
  return [DualeAIConnectionError, "Duale AI could not answer."];
}

/** A service token does not say which Agent works, and a wrong Agent is refused in the words of a missing permission. */
export const CHECK_THE_AGENT =
  "Check the Agent: DUALEAI_AGENT_ID or createSdk({ agentId }) names it, by the ID on its page in the Platform. Without this setting, the SDK uses the ID of the token's service account.";

/** The error of a request that names the Agent. */
function agentError(status: number, problem: ProblemDetailsWire | null): DualeAIError {
  const error = answerError(status, problem);
  return status === 403 ? new DualeAIAuthError(`${error.message} ${CHECK_THE_AGENT}`, error) : error;
}

/** What Duale AI says of a failure: each refused field with its reason, and when to come back. */
function explanation({ detail, errors, retry_after_seconds: seconds }: ProblemDetailsWire): string {
  const sentences = [detail];
  // TODO: a `message` that repeats `detail` is said twice: "Permission denied. Permission denied." Say it once.
  for (const { field, message } of errors ?? []) sentences.push(field == null ? message : `${field}: ${message}`);
  if (seconds != null) sentences.push(`Try again in ${seconds} s`);
  return sentences.map((sentence) => (sentence.endsWith(".") ? sentence : `${sentence}.`)).join(" ");
}
function publicDetails(problem: ProblemDetailsWire): ProblemDetails {
  return {
    status: problem.status,
    title: problem.title,
    detail: problem.detail,
    errorCode: problem.error_code,
    errors: (problem.errors ?? []).map(({ message, details, field }) => ({ message, details, field: field ?? null })),
    retryable: problem.retryable ?? null,
    retryAfterSeconds: problem.retry_after_seconds ?? null,
    ownerActionRequired: problem.owner_action_required ?? null,
    errorCategory: problem.error_category ?? null,
    traceId: problem.trace_id ?? null,
  };
}

/**
 * The error that one caller gets. A copy, because one failure can end several calls, and each needs its own Task and its
 * own stack. Throws again what is no failure of the exchange, such as a bug.
 */
export function publicError(error: unknown, taskId: string | null): DualeAIError {
  if (!(error instanceof DualeAIError)) throw error;
  const Type = [DualeAIAuthError, BusinessError, DualeAIConnectionError, ConfigurationError].find(
    (type) => error instanceof type,
  );
  return new (Type ?? DualeAIError)(error.message, {
    code: error.code,
    retryable: error.retryable,
    taskId,
    traceId: error.traceId,
    problemDetails: error.problemDetails,
    cause: error.cause,
  });
}

function connectionLost(cause: unknown): never {
  throw lost("The connection to Duale AI was lost.", cause);
}

/** The error of `JSON.parse` quotes the text, so it goes no further. */
export function parseJson(text: string, where: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw unreadable(`${where} is not JSON`);
  }
}

// Waiting

/** Aborts with the first of the two. */
export function eitherSignal(one: AbortSignal, other: AbortSignal | undefined): AbortSignal {
  return other === undefined ? one : AbortSignal.any([one, other]);
}

/** Gives up on `promise` when the signal aborts, with its reason. What the promise does later is ignored. */
export async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = Promise.withResolvers<never>();
  const giveUp = (): void => {
    aborted.reject(signal.reason);
  };
  signal.addEventListener("abort", giveUp);
  if (signal.aborted) giveUp();
  try {
    return await Promise.race([aborted.promise, promise]);
  } finally {
    signal.removeEventListener("abort", giveUp);
  }
}

/** Whether `work` ends within `ms`. Throws what it throws. */
export async function settlesWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, ms, false);
  });
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Keeps the process running, since somebody waits for it. */
export async function wait(ms: number, signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const passed = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await abortable(passed, signal);
  } finally {
    clearTimeout(timer);
  }
}
