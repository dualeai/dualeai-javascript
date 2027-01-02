import { attachFiles } from "./attachments.js";
import type { Context } from "./context.js";
import { call, CHECK_THE_AGENT, followTask, publicError, REFUSED, taskFailure } from "./events/client.js";
import type { TaskEnd } from "./events/client.js";
import { textSteps } from "./events/text.js";
import { tasksPath } from "./events/transport.js";
import { BusinessError, DualeAIAuthError, TaskStoppedError } from "./exceptions.js";
import type { Attachment } from "./models/attachment.types.js";
import type { BridgeTaskContinueRequest, BridgeTaskCreateRequest, BridgeTaskResult } from "./models/bridge.types.js";
import { bridgeBridgeTaskContinueRequestSchema, bridgeBridgeTaskCreateRequestSchema } from "./models/bridge.zod.js";
import type { RoutingPolicy as RoutingPolicyWire } from "./models/routing-policy.types.js";
import { taskIdSchema } from "./models/task-id.zod.js";
import type { TaskListLLMCostQueryRequest } from "./models/task-llm-cost.types.js";
import { taskLlmCostTaskListLLMCostResponseSchema } from "./models/task-llm-cost.zod.js";
import { taskOutcomeSchema } from "./models/task-outcome.zod.js";
import { taskStopTaskStopAcceptedSchema } from "./models/task-stop.zod.js";
import { pageResponse, pageResponseTo } from "./page-response.js";
import { checkOptions, resultReader, signalOf } from "./result-schema.js";
import type { ResultReader } from "./result-schema.js";
import type { ToolHost } from "./tools/host.js";
import type { AgentResponse, CallOptions, RoutingPolicy, ServerResponseLike, TaskOptions } from "./types.js";
import { closedList, readWire, unreadable } from "./wire.js";

/** What every Task of one SDK shares. */
export interface Shared {
  readonly context: Context;
  readonly tools: ToolHost;
}

/** `ask()` and `next()` take the same options. The type of `result` is checked by `resultReader()`. */
export type HandOverOptions = TaskOptions & { result?: unknown; streaming?: boolean | undefined };
type TaskRequest = BridgeTaskCreateRequest | BridgeTaskContinueRequest;

const DEFAULT_DEADLINE_MS = 30 * 60_000;

/** `ask()`, or `next()` when there is a parent. Resolves once Duale AI has accepted the Task. */
export async function handOver(
  shared: Shared,
  parent: { readonly taskId: string; readonly reader: ResultReader<unknown> } | null,
  objective: string,
  options: HandOverOptions | undefined,
): Promise<AgentResponse<unknown>> {
  const name = parent === null ? "ask()" : "next()";
  checkOptions(name, options, ["taskId", "deadline", "priority", "routing", "files", "result", "streaming", "signal"]);
  const { deadline, priority, routing, files, result, streaming, signal } = options ?? {};
  const taskId = options?.taskId === undefined ? crypto.randomUUID() : checkedTaskId(name, options.taskId);
  if (deadline !== undefined && !(deadline instanceof Date && Number.isFinite(deadline.getTime()))) {
    throw new TypeError('"deadline" takes a valid Date, such as new Date(Date.now() + 10 * 60_000).');
  }
  const reader = parent !== null && result === undefined ? parent.reader : resultReader(result);
  const routing_policy = routingWire(routing);
  const request = (attachments: Attachment[] | undefined): TaskRequest => ({
    ...(parent === null ? { type: "create" } : { type: "continue", parent_task_id: parent.taskId }),
    task_id: taskId,
    objective,
    priority,
    attachments,
    routing_policy,
    response_format: reader.responseFormat,
    response_stream: streaming,
    deadline: (deadline ?? new Date(Date.now() + DEFAULT_DEADLINE_MS)).toISOString(),
  });
  // Duale AI refuses it too, by a rule that its schema does not say.
  if (taskId === parent?.taskId) {
    throw new TypeError('next() takes a "taskId" of its own, not the one of the Task that it continues.');
  }
  checkRequest(request(undefined));

  const { context, tools } = shared;
  const task = { taskId, isNew: options?.taskId === undefined };
  const attachments = files === undefined ? undefined : await attachFiles(context, task, files, signal);
  const hosted = await tools.host(taskId, signal).catch((error: unknown) => {
    signal?.throwIfAborted();
    // Several calls can wait for the same Tools: each caller learns its own Task.
    throw publicError(error, taskId);
  });
  // Written again, since the default deadline is counted from here: sending the files can take minutes.
  const body = request(attachments);
  try {
    // The Task ID makes two sendings one Task.
    await call(context, "http-bridge", (target) => ({ method: "POST", path: tasksPath(target), body }), {
      read: null,
      taskId,
      signal,
    });
  } catch (error) {
    hosted.failed();
    throw error;
  }
  hosted.submitted();
  return agentResponse(shared, taskId, reader);
}

/** Refuses what Duale AI would refuse, before a file leaves. Says our own option and what it takes, never its value. */
function checkRequest(request: TaskRequest): void {
  const schema =
    request.type === "create" ? bridgeBridgeTaskCreateRequestSchema : bridgeBridgeTaskContinueRequestSchema;
  const issue = schema.safeParse(request).error?.issues[0];
  if (issue === undefined) return;
  const words = closedList(issue).join(", ");
  let why = words === "" ? issue.message : `it takes ${words}.`;
  // The schema is a copy in JSON by now: nothing else in it can be refused.
  if (issue.path[0] === "response_format") {
    why = `its schema has a whole number beyond ${Number.MAX_SAFE_INTEGER}, which JavaScript cannot hold exactly.`;
  }
  throw new TypeError(`"${issue.path.map((part) => optionOf(String(part))).join(".")}" is refused: ${why}`);
}

const RENAMED = new Map([
  ["routing_policy", "routing"],
  ["response_format", "result"],
  ["response_stream", "streaming"],
]);
/** The option that a field of the request comes from. */
function optionOf(field: string): string {
  return RENAMED.get(field) ?? field.replaceAll(/_(.)/g, (_, letter: string) => letter.toUpperCase());
}

function routingWire(routing: RoutingPolicy | undefined): RoutingPolicyWire {
  const wire = {
    target_accuracy: routing?.targetAccuracy,
    target_permissiveness: routing?.targetPermissiveness,
    cost_sensitivity: routing?.costSensitivity,
    speed_preference: routing?.speedPreference,
    // A `null`, which the types refuse, stays one: the request is refused, where leaving it out would say nothing.
    required_capabilities: routing?.requiredCapabilities && [...routing.requiredCapabilities],
    preferred_capabilities: routing?.preferredCapabilities && [...routing.preferredCapabilities],
  };
  checkOptions('"routing"', routing, Object.keys(wire).map(optionOf));
  return wire;
}

/** The whole rule in one sentence, wherever the ID is given. */
export function checkedTaskId(name: string, taskId: unknown): string {
  const { success, data } = taskIdSchema.safeParse(taskId);
  if (success) return data;
  const { minLength, maxLength } = taskIdSchema.meta() ?? {};
  const length = `${String(minLength)} to ${String(maxLength)}`;
  throw new TypeError(`${name} takes a "taskId" of ${length} letters, digits, "_" or "-".`);
}

export function agentResponse<T>(shared: Shared, taskId: string, reader: ResultReader<T>): AgentResponse<T> {
  const { context } = shared;
  return {
    taskId,

    async result(options) {
      const signal = signalOf("result()", options);
      const end = await followTask(context, { taskId, signal }, () => undefined);
      return reader.read(completed(end, taskId), taskId);
    },

    async status(options) {
      const read = (value: unknown) => readWire(taskOutcomeSchema, value, "the answer to status()");
      const told = await call(
        context,
        "analytics",
        ({ tenantId, agentId }) => ({
          method: "GET",
          path: `/v1/hpke/agents/${agentId}/tasks/${taskId}/status?tenant_id=${tenantId}`,
        }),
        { read, taskId, signal: signalOf("status()", options) },
      ).catch((error: unknown) => {
        // Here it is an answer: Duale AI has recorded nothing for this ID.
        if (error instanceof BusinessError && error.code === "NOT_FOUND") return null;
        throw error;
      });
      if (told === null) return null;
      const { status, public_error_code, started_at, ended_at } = told;
      return {
        status,
        errorCode: public_error_code,
        startedAt: started_at === null ? null : new Date(started_at),
        endedAt: ended_at === null ? null : new Date(ended_at),
      };
    },

    async llmCost(options) {
      const what = "the answer to llmCost()";
      const read = (value: unknown) => {
        const [entry, ...others] = readWire(taskLlmCostTaskListLLMCostResponseSchema, value, what).tasks;
        if (entry?.task.task_id !== taskId || others.length > 0) {
          throw unreadable(`${what} is not about this one Task`);
        }
        if (entry.result === "forbidden") {
          throw new DualeAIAuthError(`${REFUSED} ${CHECK_THE_AGENT}`, {
            code: "AUTHORIZATION_FAILED",
          });
        }
        if (entry.result === "not_found") return null;
        return {
          byCurrency: Object.fromEntries(
            entry.cost_by_currency.map(({ currency, total_cost }) => [currency, total_cost]),
          ),
        };
      };
      return call(
        context,
        "analytics",
        ({ tenantId, agentId }) => ({
          method: "POST",
          path: `/v1/hpke/metrics/tenant/${tenantId}/task-llm-costs`,
          body: { tasks: [{ agent_id: agentId, task_id: taskId }] } satisfies TaskListLLMCostQueryRequest,
        }),
        { read, taskId, signal: signalOf("llmCost()", options) },
      );
    },

    async *streamText(options) {
      const signal = signalOf("streamText()", options);
      if (!reader.isText) throw new TypeError("This Task gives data, not text: call result().");
      const { end, shown } = yield* textSteps(context, taskId, signal, 0);
      const text = String(await reader.read(completed(end, taskId), taskId));
      if (text !== shown) yield text;
    },

    // The two forms of `toResponse()` are told apart here, which the compiler does not follow.
    toResponse: (async (first?: ServerResponseLike | CallOptions, second?: CallOptions) => {
      if (first !== undefined && "writeHead" in first) {
        return pageResponseTo(first, context, taskId, reader, signalOf("toResponse()", second));
      }
      return pageResponse(context, taskId, reader, signalOf("toResponse()", first));
    }) as AgentResponse<T>["toResponse"],

    async stop(reason, options) {
      const read = (value: unknown) => readWire(taskStopTaskStopAcceptedSchema, value, "the answer to stop()");
      const { accepted_at } = await call(
        context,
        "http-bridge",
        (target) => ({ method: "POST", path: `${tasksPath(target)}/${taskId}/stop`, body: { reason } }),
        { read, taskId, signal: signalOf("stop()", options) },
      );
      return { taskId, acceptedAt: new Date(accepted_at) };
    },

    // The type follows the option `result`, which `resultReader()` checks.
    next: ((objective: string, options?: HandOverOptions) =>
      handOver(shared, { taskId, reader }, objective, options)) as AgentResponse<T>["next"],
  };
}

function completed(end: TaskEnd, taskId: string): BridgeTaskResult {
  if (end.type === "task.completed") return end.result;
  if (end.type === "task.stopped") throw new TaskStoppedError(end.cause, end.reason, taskId);
  throw taskFailure(end, taskId);
}
