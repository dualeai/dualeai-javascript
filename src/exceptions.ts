import type { ErrorCategory } from "./models/problem-details.types.js";
import type { PublicErrorCode } from "./models/public-error-code.types.js";
import type { TaskStopCause } from "./models/bridge.types.js";
import type { LibraryDocumentReceipt } from "./types.js";

/** A code that a later version of Duale AI may add. */
type Other = string & {};
/** The [error reference](https://duale.ai/en/docs/sdk/errors#task-outcomes) explains each code. */
export type ErrorCode = PublicErrorCode | Other;

/** One refused value of a request. */
export interface ProblemError {
  readonly message: string;
  readonly details: string;
  readonly field: string | null;
}
/** The answer of Duale AI behind an error, as far as this version knows its fields. */
export interface ProblemDetails {
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly errorCode: ErrorCode;
  readonly errors: readonly ProblemError[];
  /** Null when Duale AI cannot tell. */
  readonly retryable: boolean | null;
  readonly retryAfterSeconds: number | null;
  /** True when an administrator must first change the account or its settings. */
  readonly ownerActionRequired: boolean | null;
  readonly errorCategory: ErrorCategory | Other | null;
  readonly traceId: string | null;
}

/** The base of every error of the SDK, except the `TypeError` of a wrong option. */
export class DualeAIError extends Error {
  /** Duale AI's word for the failure, such as `"BILLING_LIMIT_EXCEEDED"`. Null when it gave none. */
  readonly code: ErrorCode | null;
  /** True when a later try can succeed. After a `TaskFailedError`, that try needs a new `taskId`. */
  readonly retryable: boolean;
  readonly taskId: string | null;
  /** For the support of Duale AI: it finds this failure. */
  readonly traceId: string | null;
  readonly problemDetails: ProblemDetails | null;
  /** The error underneath. Never one that quotes a token, a request, a result or an upload address. */
  declare readonly cause?: unknown;

  /** A fact that is left out is not known: null, and not retryable. */
  constructor(message: string, facts: ErrorFacts) {
    super(message, facts.cause === undefined ? undefined : { cause: facts.cause });
    this.code = facts.code ?? null;
    this.retryable = facts.retryable ?? false;
    this.taskId = facts.taskId ?? null;
    this.traceId = facts.traceId ?? null;
    this.problemDetails = facts.problemDetails ?? null;
  }
}
type ErrorFacts = Partial<Omit<DualeAIError, "name" | "message" | "stack">>;

/** The token, the sign-in or a permission is refused. A wrong `agentId` shows as a missing permission. */
export class DualeAIAuthError extends DualeAIError {}
/** Duale AI refused the request, such as a wrong value, or the ID of a Library that does not exist. */
export class BusinessError extends DualeAIError {}
/**
 * No usable answer came, and the Task can still be running. When `retryable`, make the same call again, with the
 * `taskId` of this error for `ask()` and `next()`. Otherwise, correct what the message names, such as the clock of the
 * machine.
 */
export class DualeAIConnectionError extends DualeAIError {}
/**
 * A setting is missing or refused, such as the token, or the SDK cannot trust or read the key of the endpoint. Tools that
 * cannot be served throw it too: `serveTools()` finds none, runs already, or is not on Node or Bun, or they are too large
 * together.
 */
export class ConfigurationError extends DualeAIError {}
/**
 * The Task failed, and `code` says why. It never runs again: use a new `taskId`, or continue it with `next()`, unless it
 * was refused before it started, such as with an empty wallet.
 */
export class TaskFailedError extends DualeAIError {}

/** The Task was stopped before its end. */
export class TaskStoppedError extends DualeAIError {
  /** `"stop_request"`: somebody asked for it. `"wallet_empty"`: the money ran out. */
  override readonly cause: TaskStopCause | Other;
  /** The text given to `stop()`, or the words of Duale AI. */
  readonly reason: string;

  constructor(cause: TaskStopCause | Other, reason: string, taskId: string) {
    super(`The Task was stopped: ${reason}`, { taskId });
    this.cause = cause;
    this.reason = reason;
  }
}

/** The result does not match the schema of the request. */
export class ResultValidationError extends DualeAIError {
  /** Where the result differs, and how. A logger does not print it: some schema libraries quote the refused value. */
  declare readonly issues: readonly { readonly path: readonly (string | number)[]; readonly message: string }[];
  /** The result that was paid for. A logger does not print it. */
  declare readonly result: unknown;

  constructor(message: string, taskId: string, issues: ResultValidationError["issues"], result: unknown) {
    super(message, { taskId });
    Object.defineProperty(this, "issues", { value: issues, enumerable: false });
    Object.defineProperty(this, "result", { value: result, enumerable: false });
  }
}

/**
 * A file could not be opened, sent or read. No Task started. When `retryable`, send the same `ask()` again, with the
 * `taskId` of this error, or give `libraries.upload()` the files that `completedReceipts` lacks. Otherwise, correct what
 * the message names.
 */
export class LibraryUploadError extends DualeAIError {
  readonly filename: string;
  /** The files of the same call that arrived. */
  readonly completedReceipts: readonly LibraryDocumentReceipt[];

  constructor(
    message: string,
    filename: string,
    completedReceipts: readonly LibraryDocumentReceipt[],
    facts: ErrorFacts,
  ) {
    super(message, facts);
    this.filename = filename;
    this.completedReceipts = completedReceipts;
  }
}

/**
 * Throw it from the function of a Tool, before the function changes anything, when this process cannot do the work, such
 * as when its database does not answer: another host gets the call, or this one again after 5 seconds. The log of this
 * process keeps the message and the `cause`, which the model never reads.
 */
export class TryAnotherHost extends Error {}

// Each `name` comes from a key: a tool that shortens names changes those of the classes, and keeps keys.
for (const [name, type] of Object.entries({
  DualeAIError,
  DualeAIAuthError,
  BusinessError,
  DualeAIConnectionError,
  ConfigurationError,
  TaskFailedError,
  TaskStoppedError,
  ResultValidationError,
  LibraryUploadError,
  TryAnotherHost,
})) {
  Object.defineProperty(type.prototype, "name", { value: name, configurable: true, writable: true });
}
