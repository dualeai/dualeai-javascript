/// <reference lib="esnext.disposable" preserve="true" />
// The public types, except the error classes, which are values too. The line above gives `AsyncDisposable` to a project
// whose own `lib` lacks it.
import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";
import type { Capability } from "./models/capability.types.js";
import type { PredefinedResponseFormat } from "./models/response-format.types.js";
import type { PriorityClass } from "./models/priority-class.types.js";

export type { Capability, PriorityClass };

/** Any value that JSON can hold. */
export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue | undefined };
export interface JsonObject {
  readonly [key: string]: JsonValue | undefined;
}

/** A word that a later version of Duale AI may add. */
type Other = string & {};

/**
 * Where the SDK writes what it has to say. `console` is one. The SDK writes no token, request or result there, but an
 * error that your own function throws arrives whole.
 */
export interface Logger {
  debug(message: string, details?: object): void;
  info(message: string, details?: object): void;
  warn(message: string, details?: object): void;
  error(message: string, details?: object): void;
}

export interface SDKOptions {
  /**
   * The service token that signs the SDK in. Without this option, the SDK reads `DUALEAI_TOKEN` at the first call. When
   * the option is there and its value is `undefined` or empty, the first call is refused: a customer whose token is
   * missing never acts with yours.
   */
  token?: string | undefined;
  /**
   * The ID of the Agent that does the Tasks, such as `"invoice-review"`. For a second Agent, make a second SDK.
   * Leave it out when you only use Libraries. Default: `DUALEAI_AGENT_ID`, then the ID of the token's service account:
   * only the account supplied with an Agent has the ID of this Agent. `undefined` or an empty text is refused as for
   * `token`.
   */
  agentId?: string | undefined;
  /**
   * The https address, without a path, that your administrator gives you. Default: `DUALEAI_ENDPOINT`, then Duale AI's
   * own address.
   */
  endpoint?: string | undefined;
  /**
   * The path of the root public key file that your administrator gives you, when Duale AI runs in your own
   * infrastructure. It replaces Duale AI's own roots, so set `endpoint` too. Default: `DUALEAI_TRUSTED_ROOTS_FILE`,
   * then Duale AI's own roots. It needs a file system.
   */
  trustedRootsFile?: string | undefined;
  /** Default: warnings and errors go to `console`. */
  logger?: Logger | undefined;
}

/**
 * A person who is signed in to Duale AI, in place of a service token. Make one SDK for each person, and close it when
 * they sign out: until then, it can still act as them.
 *
 * @experimental For Duale AI's own applications. It can change in any version.
 */
export interface SignInOptions {
  signIn: SignIn;
  tenantId: string;
  agentId: string;
  endpoint?: string | undefined;
  trustedRootsFile?: string | undefined;
  logger?: Logger | undefined;
}
/** @experimental See {@link SignInOptions}. */
export interface SignIn {
  /** Called each time that the SDK needs a new access. Returns a sign-in that is still valid, or rejects. */
  getCredential(): Promise<SignInCredential>;
}
/** @experimental See {@link SignInOptions}. */
export interface SignInCredential {
  readonly accessToken: string;
  /** Signs the proof (RFC 9449) of one request. */
  createProof(url: string, method: string, nonce: string | undefined): Promise<string>;
}

export interface CallOptions {
  /** Ends this call, never the Task. The call then throws `signal.reason`. */
  signal?: AbortSignal | undefined;
}

/**
 * Any schema that checks a value and describes itself as JSON Schema: Zod 4.2 or later, or ArkType 2.1.28 or later. Zod
 * Mini needs `z.toJSONSchema()`, and Valibot `toStandardJsonSchema()` of `@valibot/to-json-schema`.
 */
export interface Schema<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaV1.Props<Input, Output> & StandardJSONSchemaV1.Props<Input, Output>;
}
export type InferResult<S extends Schema> = StandardSchemaV1.InferOutput<S>;

/** The form of a text answer. `"json"` gives a string: give a schema to get an object. */
export type ResultWord = PredefinedResponseFormat;

/** A plain JSON Schema. Its root says what it accepts, with one of these words. */
export type JsonSchema = { readonly [keyword: string]: unknown; readonly "~standard"?: never } & (
  | { readonly type: string | readonly string[] }
  | { readonly $ref: string }
  | { readonly anyOf: readonly unknown[] }
  | { readonly oneOf: readonly unknown[] }
  | { readonly allOf: readonly unknown[] }
  | { readonly enum: readonly unknown[] }
  | { readonly const: unknown }
);

/**
 * What weighs in the choice of a model. The numbers go from 0 to 1. In `next()`, an absent wish keeps the one of the
 * earlier Task, and `null` or an empty list clears it.
 */
export interface RoutingPolicy {
  /** Higher when a mistake costs more. */
  targetAccuracy?: number | null | undefined;
  /** Higher for a model that answers sensitive but allowed requests directly, instead of holding back. */
  targetPermissiveness?: number | null | undefined;
  /** Higher for a cheaper model. By default, lower prices weigh a little. With 0 or `null`, they do not. */
  costSensitivity?: number | null | undefined;
  /** Higher for a faster answer. */
  speedPreference?: number | null | undefined;
  /** What the work needs. When no model has them all, the closest one is used. */
  requiredCapabilities?: readonly Capability[] | undefined;
  /** What would help the work, without being needed. */
  preferredCapabilities?: readonly Capability[] | undefined;
}

declare const filePath: unique symbol;
/** A file on this computer, made by `fromPath()` alone. */
export interface FilePath {
  readonly [filePath]: true;
}
/** Data in memory, a file that a person picked, or a file on this computer. */
export type FileInput =
  | File
  | FilePath
  | {
      readonly data: Blob | Uint8Array;
      readonly filename: string;
      /** What the file is, for the Agent to read. */
      readonly description?: string | undefined;
    };

export interface TaskOptions extends CallOptions {
  /**
   * Your own ID, of 10 to 128 letters, digits, "_" or "-". For 30 days, the same ID gives back the first Task, even
   * when the request has changed, and never starts a second one. Default: a random one.
   */
  taskId?: string | undefined;
  /**
   * When the Task must end. Default: in 30 minutes. A time closer than 3 minutes, or later than 30 days, becomes that
   * limit without an error.
   */
  deadline?: Date | undefined;
  /** `"fast"` waits less, at the fast price. Default: `"standard"`. */
  priority?: PriorityClass | undefined;
  routing?: RoutingPolicy | undefined;
  /**
   * `ask()` sends them and waits until Duale AI can read them, which can take minutes. They stay in a Library that
   * later Tasks of the same Agent can read, until someone deletes them.
   */
  files?: readonly FileInput[] | undefined;
}
export interface TextResult {
  /**
   * The form of the text. Default: `"text"`, which holds hidden characters that mark it as written by software. The
   * other forms have none.
   */
  result?: ResultWord | undefined;
  /**
   * Sends the text while it is written, for plain text and `"markdown"`. Default: `false`, or in `next()` the choice of
   * the earlier Task.
   */
  streaming?: boolean | undefined;
}
export interface SchemaResult<S extends Schema> {
  /** The schema of the result: an object, a list or a single value. */
  result: S;
  streaming?: false | undefined;
}
export interface JsonSchemaResult {
  /** Duale AI checks the result against it. The SDK types it as `JsonValue`. */
  result: JsonSchema;
  streaming?: false | undefined;
}

export interface TaskStopAccepted {
  readonly taskId: string;
  readonly acceptedAt: Date;
}

/** The answer of an Express or Node server, as far as `toResponse()` uses it. */
export interface ServerResponseLike {
  writeHead(status: number, headers: Record<string, string>): unknown;
  write(text: string): boolean;
  end(): unknown;
  once(event: "close" | "drain", listener: () => void): unknown;
  readonly destroyed: boolean;
}

/** One Task. It is an ID, not a connection: it reads only while you read, as many times as you want, for 30 days. */
export interface AgentResponse<T = string> {
  readonly taskId: string;
  /**
   * Waits for the end of the Task and gives its result. With a wrong ID, such as the ID of another Agent's Task, or
   * after 30 days, it waits without an error: `signal` ends the wait, never the Task. Throws a `TaskFailedError`, a
   * `TaskStoppedError`, or a `ResultValidationError` when the result does not match the schema.
   */
  result(options?: CallOptions): Promise<T>;
  /**
   * The whole text so far, each time it changes: show it in place of the one before. The last one is the final text, or
   * the loop throws as `result()` does. With a schema there is no text, and it throws a `TypeError`.
   */
  streamText(options?: CallOptions): AsyncGenerator<string, void, undefined>;
  /**
   * Passes the Task on to a page, which reads it with `EventSource`: check first that the visitor may read it. Each
   * message is JSON, the whole text so far or the result of a schema. Then comes `done`, with `{ status }`: close the
   * `EventSource` there, or it starts again.
   */
  toResponse(options?: CallOptions): Promise<Response>;
  toResponse(response: ServerResponseLike, options?: CallOptions): Promise<void>;
  /**
   * Asks Duale AI to end the Task. `reason` has 1 to 500 characters. The answer does not say that the Task stopped:
   * `result()` does, with a `TaskStoppedError`.
   */
  stop(reason: string, options?: CallOptions): Promise<TaskStopAccepted>;
  /**
   * A new Task that continues this one from the work done so far, even after a failure, unless this one was refused
   * before it started. Wait for `result()` first when it needs the end of that work. Unless you give others, it keeps
   * the `result`, `streaming` and `routing` of this one, but never its `deadline` or `priority`.
   */
  next(
    objective: string,
    options?: TaskOptions & Pick<TextResult, "streaming"> & { result?: never },
  ): Promise<AgentResponse<T>>;
  next(objective: string, options: TaskOptions & TextResult & { result: ResultWord }): Promise<AgentResponse>;
  next<S extends Schema>(
    objective: string,
    options: TaskOptions & SchemaResult<S>,
  ): Promise<AgentResponse<InferResult<S>>>;
  next(objective: string, options: TaskOptions & JsonSchemaResult): Promise<AgentResponse<JsonValue>>;
}

export interface ToolOptions<S extends Schema> {
  /** The name that the model reads. */
  name: string;
  /** What the function does and when to call it, for the model. */
  description: string;
  /** The schema of one object. The SDK checks what the model sends before it calls the function. */
  inputSchema: S;
  /**
   * At most one hour. A call also ends shortly before the `deadline` of its Task. `signal` then aborts, and the model
   * reads that the function gave no answer.
   */
  timeoutMs: number;
}
export interface ToolContext {
  /**
   * Aborts after `timeoutMs`, or 30 seconds after `close()`. A function that ignores it goes on, but the Task no longer
   * waits for it.
   */
  readonly signal: AbortSignal;
  /** Says whose request this call serves. The model never chooses it. */
  readonly taskId: string;
  /**
   * Names the call. A call can come twice, and the model can ask again under a new ID: when the function changes
   * something, give the change its own key, such as `refund-1042`, and make it only once.
   */
  readonly toolCallId: string;
}
/**
 * Returns text, a value that JSON can hold, or nothing. When it throws, the model reads the name and the message of the
 * error, so keep secrets out of both.
 */
export type ToolFunction<S extends Schema> = (input: StandardSchemaV1.InferOutput<S>, context: ToolContext) => unknown;

export type Tags = Readonly<Record<string, string | number | boolean>>;
export interface Library {
  readonly id: string;
  readonly path: string;
  readonly tags: Tags;
  /** `"user:"`, `"agent:"` or `"service_account:"`, then the ID. */
  readonly updatedBy: string;
  readonly updatedAt: Date;
  readonly createdAt: Date;
}
export interface LibraryDocumentFailure {
  readonly code: string;
  readonly title: string;
  readonly detail: string;
  readonly retryable: boolean;
  readonly traceId: string | null;
}
export interface LibraryDocument {
  readonly documentId: string;
  readonly libraryId: string;
  readonly filename: string;
  readonly description: string | null;
  readonly contentType: string | null;
  readonly sizeBytes: number;
  /** Null until the pages are counted. */
  readonly pageCount: number | null;
  readonly status: "queued" | "processing" | "ready" | "failed" | Other;
  /** From 0 to 100. Null while the document is `queued`. */
  readonly progressPct: number | null;
  /** Why the document is `failed`. Null for every other status. */
  readonly failure: LibraryDocumentFailure | null;
  readonly tags: Tags;
  readonly createdAt: Date;
}
export interface LibraryDocumentPage {
  readonly documents: readonly LibraryDocument[];
  /** Give it to the next call. Null on the last page. */
  readonly nextCursor: string | null;
}
export interface LibraryDocumentReceipt {
  readonly documentId: string;
  readonly libraryId: string;
  readonly filename: string;
}
export interface LibrariesClient {
  /**
   * Creates the Library, or gives back the one that has this path. `path` is the whole path, such as
   * `agent/purchasing/contracts` for the Agent `purchasing`. The service account supplied with this Agent can use only
   * paths under `agent/purchasing/`: any other throws a `DualeAIAuthError`.
   */
  create(library: { path: string }, options?: CallOptions): Promise<Library>;
  /** Gives every Library that the service account can access. */
  list(options?: CallOptions): Promise<readonly Library[]>;
  get(libraryId: string, options?: CallOptions): Promise<Library>;
  /** `tags` replaces all the tags. What you leave out stays. A new `path` changes who can access the Library. */
  update(
    libraryId: string,
    change: { path?: string | undefined; tags?: Tags | undefined },
    options?: CallOptions,
  ): Promise<Library>;
  /** Only a person can delete a whole Library: with a service token, it throws a `DualeAIAuthError`. */
  delete(libraryId: string, options?: CallOptions): Promise<void>;
  /**
   * Sends the files and gives a receipt for each, in the same order. A file sent again becomes a second document.
   * `waitForDocument()` says when one is readable.
   */
  upload(
    libraryId: string,
    files: readonly FileInput[],
    options?: CallOptions,
  ): Promise<readonly LibraryDocumentReceipt[]>;
  listDocuments(
    libraryId: string,
    options?: CallOptions & {
      /** From 1 to 500. Default: 100. */
      limit?: number | undefined;
      /** The `nextCursor` of the page before. */
      cursor?: string | null | undefined;
    },
  ): Promise<LibraryDocumentPage>;
  getDocument(libraryId: string, documentId: string, options?: CallOptions): Promise<LibraryDocument>;
  /** Waits until the document is `ready` or `failed`: read `status`. Only `signal` limits the wait. */
  waitForDocument(libraryId: string, documentId: string, options?: CallOptions): Promise<LibraryDocument>;
  /**
   * Deletes one document, which the Dashboard can restore for 30 days. Needs the permission `library:delete`, which the
   * service account supplied with an Agent does not have.
   */
  deleteDocument(libraryId: string, documentId: string, options?: CallOptions): Promise<void>;
}

export interface DualeAISDK extends AsyncDisposable {
  /** Delegates a Task. Resolves when Duale AI has accepted it: from then on, your process can end without losing it. */
  ask(objective: string, options?: TaskOptions & TextResult): Promise<AgentResponse>;
  ask<S extends Schema>(
    objective: string,
    options: TaskOptions & SchemaResult<S>,
  ): Promise<AgentResponse<InferResult<S>>>;
  ask(objective: string, options: TaskOptions & JsonSchemaResult): Promise<AgentResponse<JsonValue>>;
  /**
   * Opens a Task by its ID, and sends nothing: a wrong ID, such as the ID of another Agent's Task, gives no error. Give
   * the schema of the request to get the same type back. A Task opened this way never calls your Tools: for that, send
   * the same request again, with the same `taskId`.
   */
  openTask(taskId: string, options?: { result?: ResultWord | undefined }): AgentResponse;
  openTask<S extends Schema>(taskId: string, options: { result: S }): AgentResponse<InferResult<S>>;
  openTask(taskId: string, options: { result: JsonSchema }): AgentResponse<JsonValue>;
  /**
   * Declares a function for the Tasks of this SDK to call: do it before `ask()`, and keep the process running. Your
   * process is then an SDK Tool Host. The last one to offer Tools to an Agent replaces those of the others: use one
   * Agent for each set of Tools, in each environment. When the function throws, the model reads the name and the
   * message of the error.
   */
  tool<S extends Schema, F extends ToolFunction<S>>(options: ToolOptions<S>, run: F): F;
  /** The Libraries that the service account can access. */
  readonly libraries: LibrariesClient;
  /**
   * Takes no new Task, gives the running Tool calls 30 seconds to finish, then ends every call that still waits, and
   * refuses new ones. Stops no Task. `await using` does it for you.
   */
  close(): Promise<void>;
}
