// An SDK whose Agent is a function of your test. Only the network is replaced: the options, the Tools and their checks,
// the live text, the check of the result and the errors are the real ones.
import { z, type ZodType } from "zod";
import { consoleLogger } from "./config.js";
import { TIMING } from "./context.js";
import type { Timing } from "./context.js";
import { abortable, isTaskEnd } from "./events/client.js";
import { lost } from "./events/transport.js";
import type { OutgoingRequest, Service, Target, Transport } from "./events/transport.js";
import type { ErrorCode } from "./exceptions.js";
import type {
  AgentRegistrationMessage,
  BridgeSSEEvent,
  BridgeTaskContinueRequest,
  BridgeTaskCreateRequest,
  BridgeTaskErrorResponse,
  BridgeTaskResult,
  BridgeToolResultsRequest,
  TaskStopCause,
} from "./models/bridge.types.js";
import { bridgeBridgeSSEEventSchema } from "./models/bridge.zod.js";
import type { LibraryWithRevision, PublicIndexedDocument } from "./models/library.types.js";
import {
  libraryLibraryCreateRequestSchema,
  libraryLibraryDocumentCreateRequestSchema,
  libraryLibraryDocumentUploadRequestSchema,
  libraryLibraryPatchRequestSchema,
} from "./models/library.zod.js";
import type { ProblemError } from "./models/problem-error.types.js";
import { publicErrorCodeSchema } from "./models/public-error-code.zod.js";
import type { ResponseFormat } from "./models/response-format.types.js";
import { taskStopTaskStopRequestSchema } from "./models/task-stop.zod.js";
import { isJsonObject } from "./result-schema.js";
import { buildSdk } from "./sdk.js";
import type { DualeAISDK, JsonObject } from "./types.js";

/** One Task, as the function that plays the Agent sees it. */
export interface MockTask {
  readonly taskId: string;
  /** The Task that this one continues, after `next()`. Null after `ask()`. */
  readonly parentTaskId: string | null;
  readonly objective: string;
  readonly files: readonly { readonly filename: string; readonly description: string }[];
  /**
   * Runs a Tool declared on this SDK, with its checks, and gives what the model would read. When the Tool fails, throws
   * an error whose message is the text that the model would read: the console shows the whole error.
   */
  callTool<Result = JsonObject | string>(name: string, input: object): Promise<Result>;
  /** Adds live text, for `streamText()`, when the request says `streaming: true`. */
  write(text: string): void;
  /**
   * Ends the Task as failed: `result()` throws a `TaskFailedError` with this code. Give one that a Task can end with.
   * `problemDetails.status` is always 500 here.
   */
  fail(code: ErrorCode): never;
  /** Ends the Task as stopped: `result()` throws a `TaskStoppedError`. */
  stop(cause: TaskStopCause, reason: string): never;
  /** Loses the connection for good: every later call of this SDK throws a `DualeAIConnectionError`. */
  disconnect(): never;
}

const TARGET: Target = { tenantId: "mock-tenant", agentId: "mock-agent" };
/** Nothing is far. */
const SHORT: Timing = {
  ...TIMING,
  // As long as a timer can be: a silent Task stays silent, since the mock sends no sign of life.
  silenceMs: 2 ** 31 - 1,
  firstWaitMs: 1,
  stepMs: 1,
  closeMs: 1_000,
};
/** The failures after which a new Task with the same request can succeed. */
const RETRYABLE: ReadonlySet<ErrorCode> = new Set(["LLM_PROVIDERS_UNAVAILABLE", "PARENT_TASK_UNAVAILABLE"]);

const now = (): string => new Date().toISOString();
const inOneHour = (): string => new Date(Date.now() + 3_600_000).toISOString();

/** What the other side reads of a value: a date becomes text, and a field without a value disappears. */
function throughJson(value: unknown): unknown {
  const text = JSON.stringify(value) as string | undefined;
  return text === undefined ? undefined : JSON.parse(text);
}

/** The words of Duale AI for a code. */
function wordsOf(code: ErrorCode): { title: string; detail: string } {
  const known = publicErrorCodeSchema.options.find((option) => option.value === code);
  if (known === undefined) throw new TypeError(`Duale AI has no error code "${code}".`);
  const { title = code, description = title } = known.meta() ?? {};
  return { title, detail: description };
}

/** The event of a Task that failed. */
const failure = (code: ErrorCode): BridgeTaskErrorResponse => ({
  type: "task.error",
  timestamp: now(),
  data: { ...wordsOf(code), status: 500, error_code: code, retryable: RETRYABLE.has(code) },
});

/** An answer that refuses the request. */
class Refusal extends Error {
  readonly response: Response;

  constructor(status: number, code: ErrorCode, detail: string, errors: ProblemError[] = []) {
    super(detail);
    const problem = { type: "about:blank", ...wordsOf(code), status, detail, error_code: code, errors };
    this.response = Response.json(problem, { status, headers: { "content-type": "application/problem+json" } });
  }
}
const notFound = (what: string): Refusal => new Refusal(404, "NOT_FOUND", `${what} not found`);

/** Checks what the SDK sent without a check, as Duale AI does. */
function heard<T>(schema: ZodType<T>, body: unknown): T {
  const { error } = schema.safeParse(body);
  if (error === undefined) return body as T;
  const errors = error.issues.map(({ path, message }) => {
    const field = ["body", ...path].join(".");
    return { message, details: `Field '${field}' validation failed: ${message}`, field };
  });
  throw new Refusal(422, "VALIDATION_ERROR", `Request validation failed for ${errors.length} field(s)`, errors);
}

/** Puts what the function of the test returned in the form that the request asked for. */
function resultOf(returned: unknown, format: ResponseFormat | null): BridgeTaskResult {
  const value = throughJson(returned);
  if (value === undefined) throw new TypeError("The function of createMockSdk() returned nothing: return the result.");
  if (typeof format === "object" && format !== null) {
    // Duale AI gives an object: the SDK asks for any other result in the field `value`, alone.
    const { properties, additionalProperties } = format.json_schema;
    const only = (object: unknown): boolean => isJsonObject(object) && Object.keys(object).join() === "value";
    const inValue = only(properties) && additionalProperties === false;
    // A schema of the test can have this one field too: its object is then whole already.
    const whole = isJsonObject(value) && !(inValue && !only(value));
    const held = whole ? value : inValue ? { value } : null;
    // Without an object, the text goes on as it is, and the schema of the request refuses it.
    if (held === null) return { completion: JSON.stringify(value), validated_data: null };
    return { completion: null, validated_data: held as Record<string, never> };
  }
  if (typeof value === "string") return { completion: value, validated_data: null };
  throw new TypeError(
    "The request asks for text, and the function of createMockSdk() returned something else: return a string, or give " +
      "the request a schema in `result`.",
  );
}

/** One Task: what the request asked for, and each event so far. */
interface HeldTask {
  readonly responseFormat: ResponseFormat | null;
  readonly streaming: boolean;
  readonly events: string[];
  /** No event follows: the Task ended, or the function of the test threw. */
  over: boolean;
  /** What that function threw: every later read of the Task throws it. */
  fault?: { readonly error: unknown };
}

interface HeldLibrary {
  library: LibraryWithRevision;
  readonly documents: Map<string, PublicIndexedDocument>;
}

/** Answers from memory what Duale AI answers from the network. */
class MockTransport implements Transport {
  readonly #agent: (task: MockTask) => unknown;
  readonly #lose: () => void;
  readonly #tasks = new Map<string, HeldTask>();
  readonly #libraries = new Map<string, HeldLibrary>();
  /** The names of the published Tools. */
  #tools: readonly string[] = [];
  /** The Tool calls that wait for a result, by their ID. */
  readonly #calls = new Map<string, PromiseWithResolvers<JsonObject | string>>();
  /** Resolves with the next event of any Task. */
  #news = Promise.withResolvers<undefined>();

  constructor(agent: (task: MockTask) => unknown, lose: () => void) {
    this.#agent = agent;
    this.#lose = lose;
  }

  send(service: Service, request: (target: Target) => OutgoingRequest, signal: AbortSignal): Promise<Response> {
    const { method, path, body } = request(TARGET);
    const { pathname, searchParams } = new URL(path, "https://mock.invalid");
    const steps = pathname.split("/").slice(3);
    const read = throughJson(body);
    return Promise.resolve()
      .then(() =>
        service === "http-bridge"
          ? this.#bridge(signal, steps, read)
          : this.#library(method, steps.slice(2), searchParams, read),
      )
      .catch((error: unknown) => {
        if (error instanceof Refusal) return error.response;
        throw error;
      });
  }

  put(): Promise<Response> {
    return Promise.resolve(new Response(null, { headers: { etag: '"mock"' } }));
  }

  readonly now = Date.now;

  close(): void {
    // Nothing is open.
  }

  #bridge(signal: AbortSignal, steps: string[], body: unknown): Response {
    if (steps[0] === "agent") {
      this.#tools = (body as AgentRegistrationMessage).tools.map(({ tool }) => tool.name);
      return new Response(null, { status: 202 });
    }
    // The path of the Tasks is `tenants/<ID>/agents/<ID>/tasks`.
    const [name, action] = steps.slice(5);
    if (name === undefined) {
      this.#submit(body as BridgeTaskCreateRequest | BridgeTaskContinueRequest | BridgeToolResultsRequest);
      return new Response(null, { status: 202 });
    }
    const task = this.#task(name);
    if (action === undefined) {
      return new Response(this.#follow(name, signal), { headers: { "content-type": "text/event-stream" } });
    }
    const { reason } = heard(taskStopTaskStopRequestSchema, body);
    const accepted_at = now();
    if (task?.over === false) {
      this.#add(task, { type: "task.stopped", timestamp: accepted_at, cause: "stop_request", reason });
    }
    return Response.json({ task_id: name, accepted_at }, { status: 202 });
  }

  /** Undefined for a Task that nobody asked for: as Duale AI, the mock waits for it. */
  #task(taskId: string): HeldTask | undefined {
    const task = this.#tasks.get(taskId);
    // The test is wrong, not the code that it tests: its error comes out of the SDK as it is.
    if (task?.fault !== undefined) throw task.fault.error;
    return task;
  }

  /** Every event of a Task, then each new one until no more can come. */
  #follow(taskId: string, signal: AbortSignal): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    let next = 0;
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        let task = this.#tasks.get(taskId);
        while (task === undefined || (next >= task.events.length && !task.over)) {
          await abortable(this.#news.promise, signal);
          task = this.#tasks.get(taskId);
        }
        const event = task.events[next];
        next += 1;
        if (event === undefined) controller.close();
        else controller.enqueue(encoder.encode(event));
      },
    });
  }

  #tell(): void {
    this.#news.resolve(undefined);
    this.#news = Promise.withResolvers();
  }

  #add(task: HeldTask, data: BridgeSSEEvent["data"]): void {
    // This ends a function that goes on after its Task.
    if (task.over) throw new Error("This Task is over");
    const event = { id: `${task.events.length + 1}:1`, data, timestamp: now() };
    // A refusal is a mistake in the function of the test, such as a stop without a reason.
    const { error } = bridgeBridgeSSEEventSchema.safeParse(event);
    if (error !== undefined) {
      throw new TypeError(`Duale AI never sends such a "${data.type}".\n${z.prettifyError(error)}`);
    }
    task.events.push(`id: ${event.id}\nevent: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
    task.over = isTaskEnd(data);
    this.#tell();
  }

  #submit(request: BridgeTaskCreateRequest | BridgeTaskContinueRequest | BridgeToolResultsRequest): void {
    if (request.type === "tool_results") {
      for (const result of request.tool_results) {
        const call = this.#calls.get(result.tool_call_id);
        if (result.type === "success") call?.resolve(result.output);
        else call?.reject(new Error(result.message));
      }
      return;
    }
    // The same ID gives back the first Task, even when the request changed.
    if (this.#tasks.has(request.task_id)) return;
    const parent = request.type === "continue" ? this.#task(request.parent_task_id) : undefined;
    const task: HeldTask = {
      responseFormat: request.response_format ?? parent?.responseFormat ?? null,
      streaming: request.response_stream ?? parent?.streaming ?? false,
      events: [],
      over: false,
    };
    this.#tasks.set(request.task_id, task);
    // Duale AI accepts the request, then waits for the parent until the deadline.
    if (request.type === "continue" && parent === undefined) this.#add(task, failure("PARENT_TASK_UNAVAILABLE"));
    else void this.#play(task, request);
  }

  /** Runs the function of the test, and ends the Task as it says. */
  async #play(task: HeldTask, request: BridgeTaskCreateRequest | BridgeTaskContinueRequest): Promise<void> {
    const end = (data: BridgeSSEEvent["data"]): never => {
      this.#add(task, data);
      throw new Error("This Task is over");
    };
    try {
      const returned = await this.#agent({
        taskId: request.task_id,
        parentTaskId: request.type === "continue" ? request.parent_task_id : null,
        objective: request.objective,
        files: (request.attachments ?? []).map(({ filename, description }) => ({ filename, description })),
        callTool: async <Result>(name: string, input: object) => (await this.#callTool(task, name, input)) as Result,
        write: (text) => {
          if (!task.streaming || text === "") return;
          this.#add(task, { type: "content.delta", delta: text, generation: 1, sequence: task.events.length });
        },
        fail: (code) => end(failure(code)),
        stop: (cause, reason) => end({ type: "task.stopped", timestamp: now(), cause, reason }),
        disconnect: () => {
          this.#lose();
          throw new Error("The connection is lost");
        },
      });
      end({ type: "task.completed", timestamp: now(), result: resultOf(returned, task.responseFormat) });
    } catch (error) {
      if (task.over) return;
      task.fault = { error };
      task.over = true;
      this.#tell();
    }
  }

  #callTool(task: HeldTask, name: string, input: object): Promise<JsonObject | string> {
    if (!this.#tools.includes(name)) {
      throw new TypeError(`No Tool "${name}" is declared on this SDK. Declared: ${this.#tools.join(", ") || "none"}.`);
    }
    const id = crypto.randomUUID();
    const call = Promise.withResolvers<JsonObject | string>();
    this.#calls.set(id, call);
    this.#add(task, {
      type: "tool.use",
      timestamp: now(),
      tool_call_id: id,
      name,
      input: throughJson(input) as Record<string, never>,
      // The longest time that a Tool can have: the SDK ends the function at the time limit of its declaration.
      deadline_at: inOneHour(),
    });
    return call.promise;
  }

  #library(method: string, [first, section, documentId]: string[], query: URLSearchParams, body: unknown): Response {
    if (first === "document-uploads") {
      const { size_bytes: length } = heard(libraryLibraryDocumentUploadRequestSchema, body);
      const upload = {
        upload_id: crypto.randomUUID(),
        parts: [{ part_number: 1, upload_url: "https://mock.invalid/part", offset: 0, length }],
        expires_at: inOneHour(),
        parts_expires_at: inOneHour(),
      };
      return Response.json(upload, { status: 201 });
    }
    if (first === undefined) {
      if (method === "POST") return Response.json(this.#createLibrary(body), { status: 201 });
      // Duale AI gives the newest first.
      return Response.json({ libraries: [...this.#libraries.values()].map(({ library }) => library).reverse() });
    }
    const held = this.#libraries.get(first);
    if (held === undefined) throw notFound("Library");
    if (section !== undefined) return this.#documents(method, held, documentId, query, body);
    if (method === "DELETE") throw new Refusal(403, "AUTHORIZATION_FAILED", "Only a person can delete a Library");
    if (method === "PATCH") {
      const { path, tags } = heard(libraryLibraryPatchRequestSchema, body);
      const { library } = held;
      held.library = { ...library, path: path ?? library.path, tags: tags ?? library.tags, updated_at: now() };
    }
    return Response.json(held.library);
  }

  /** The same path gives back the Library that has it. */
  #createLibrary(body: unknown): LibraryWithRevision {
    const { path } = heard(libraryLibraryCreateRequestSchema, body);
    const known = [...this.#libraries.values()].find(({ library }) => library.path === path);
    if (known !== undefined) return known.library;
    const at = now();
    const uuid = crypto.randomUUID();
    const library: LibraryWithRevision = {
      // The ID of a Library is a UUID of version 7.
      id: `${uuid.slice(0, 14)}7${uuid.slice(15)}`,
      path,
      tags: {},
      updated_by: `service_account:${TARGET.agentId}`,
      updated_at: at,
      created_at: at,
      deleted_at: null,
    };
    this.#libraries.set(library.id, { library, documents: new Map() });
    return library;
  }

  #documents(
    method: string,
    { library, documents }: HeldLibrary,
    documentId: string | undefined,
    query: URLSearchParams,
    body: unknown,
  ): Response {
    if (documentId !== undefined) {
      if (method === "DELETE") {
        documents.delete(documentId);
        return new Response(null, { status: 204 });
      }
      const document = documents.get(documentId);
      if (document === undefined) throw notFound("Document");
      return Response.json(document);
    }
    if (method === "POST") {
      const sent = heard(libraryLibraryDocumentCreateRequestSchema, body);
      const id = crypto.randomUUID();
      // Readable at once: nothing reads the bytes.
      documents.set(id, {
        document_id: id,
        library_id: library.id,
        filename: sent.filename,
        description: sent.description ?? null,
        content_type: null,
        size_bytes: sent.size_bytes,
        page_count: null,
        created_at: now(),
        deleted_at: null,
        status: "ready",
        progress_pct: 100,
        failure: null,
        tags: sent.tags ?? {},
      });
      const location = `/v1/hpke/tenants/${TARGET.tenantId}/${library.id}/documents/${id}`;
      return Response.json({ document_id: id, library_id: library.id, status: "queued", location }, { status: 202 });
    }
    const all = [...documents.values()];
    const start = all.findIndex((document) => document.document_id === query.get("cursor")) + 1;
    const end = start + Number(query.get("limit") ?? 100);
    const next_cursor = end < all.length ? all[end - 1]?.document_id : null;
    return Response.json({ documents: all.slice(start, end), next_cursor });
  }
}

/**
 * An SDK whose Agent is your function: it returns what the Agent writes, before your schema reads it. It needs no token
 * and no network, and reads nothing from the environment. An error of your own that it throws comes out of `result()` as
 * it is. For a failure of Duale AI, use `task.fail()`, `task.stop()` or `task.disconnect()`. A `TypeError` comes out too
 * when it returns nothing, or data for a request of text.
 *
 * With Jest, run the tests in the `node` environment with `NODE_OPTIONS=--experimental-vm-modules`.
 */
export function createMockSdk(agent: (task: MockTask) => unknown): DualeAISDK {
  const closed = new AbortController();
  const transport = new MockTransport(agent, () => {
    closed.abort(lost("Duale AI cannot be reached.", undefined));
    // Without this, the SDK would try for ever to read the Tool calls.
    void sdk.close();
  });
  const sdk = buildSdk({ transport, timing: SHORT, log: consoleLogger }, closed);
  return sdk;
}
