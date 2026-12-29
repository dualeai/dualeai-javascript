// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { AgentId } from "./agent-id.types.js";
import type { Attachment } from "./attachment.types.js";
import type { GeneratedJsonValue } from "./runtime.js";
import type { JsonValue } from "./json-value.types.js";
import type { PriorityClass } from "./priority-class.types.js";
import type { ProblemDetails } from "./problem-details.types.js";
import type { ResponseFormat } from "./response-format.types.js";
import type { RoutingPolicy } from "./routing-policy.types.js";
import type { TaskId } from "./task-id.types.js";
import type { Tool } from "./tool.types.js";
import type { ToolCallId } from "./tool-call-id.types.js";
/**
 * Public HTTP and SSE contracts for creating and continuing Tasks, submitting Tool Results, and managing SDK Tools for an Agent Identity. SDK Tools are your own functions, which an SDK Tool Host runs.
 */
export type Bridge = GeneratedJsonValue;
/**
 * Reports that one SDK process is shutting down. Its Tools stay available for a short time after it stops.
 */
export type AgentDeregistrationMessage = {
  agent_id: AgentId;
  process_id: string;
  deregistration_publication_id: string;
  reason: string;
  time: string;
};
/**
 * Whether this SDK process can serve registered Tool Calls.
 */
export type HeartbeatStatus = "healthy" | "degraded" | "unhealthy";
/**
 * Reports whether one SDK process can continue serving its registered Tools.
 */
export type AgentHeartbeatMessage = {
  agent_id: AgentId;
  process_id: string;
  status: HeartbeatStatus;
  time: string;
  config_hash: string;
  heartbeat_publication_id: string;
};
/**
 * Times at which Duale AI received and answered the heartbeat.
 */
export type AgentHeartbeatResponse = { server_received_at: string; server_sent_at: string; client_sent_at: string };
/**
 * Registration of one SDK Tool for an Agent Identity. `tool` describes the callable Tool. `timeout_seconds` limits how long its result can be accepted.
 */
export type RegisteredTool = { tool: Tool; timeout_seconds: number };
/**
 * Registers the complete set of Tools that one SDK process serves for its Agent Identity.
 */
export type AgentRegistrationMessage = {
  agent_id: AgentId;
  process_id: string;
  tools: RegisteredTool[];
  config_hash: string;
  manifest_publication_id: string;
  time: string;
  sdk_version: string;
};
/**
 * SSE `content.delta` event carrying one fragment of the streamed answer text.
 */
export type BridgeContentDeltaResponse = { type: "content.delta"; delta: string; generation: number; sequence: number };
/**
 * Signals that a new stream attempt starts. Discard every fragment from earlier generations.
 */
export type BridgeContentResetResponse = { type: "content.reset"; generation: number };
/**
 * Answer of a completed Task.
 */
export type BridgeTaskResult = { completion: string | null; validated_data: { [key: string]: JsonValue } | null };
/**
 * SSE `task.completed` event carrying the completed Task Result.
 */
export type BridgeTaskCompletedResponse = { type: "task.completed"; timestamp: string; result: BridgeTaskResult };
/**
 * SSE `task.error` event: the Task failed, or Duale AI refused to start it. `data` holds the Problem Details.
 */
export type BridgeTaskErrorResponse = { type: "task.error"; timestamp: string; data: ProblemDetails };
/**
 * Why a Task stopped before it completed or failed.
 */
export type TaskStopCause = "stop_request" | "wallet_empty";
/**
 * SSE `task.stopped` event emitted when a Task stops before it completes or fails. It replaces `task.completed` or `task.error` for that Task.
 */
export type BridgeTaskStoppedResponse = {
  type: "task.stopped";
  timestamp: string;
  cause: TaskStopCause;
  reason: string;
};
/**
 * SSE `tool.use` event that asks for a Tool to run.
 */
export type BridgeToolUseResponse = {
  type: "tool.use";
  timestamp: string;
  tool_call_id: ToolCallId;
  name: string;
  input: { [key: string]: JsonValue };
  deadline_at: string | null;
};
/**
 * SSE envelope for one Task event. The `data.type` value identifies the payload shape.
 */
export type BridgeSSEEvent = {
  id: string;
  data:
    | BridgeContentDeltaResponse
    | BridgeContentResetResponse
    | BridgeToolUseResponse
    | BridgeTaskCompletedResponse
    | BridgeTaskErrorResponse
    | BridgeTaskStoppedResponse;
  timestamp: string;
};
/**
 * What you want the Task to achieve, with its restrictions, what you allow the Task to do, and the context the work needs. Send non-empty text of at most 100,000 characters, without NUL characters. What the objective allows or restricts is a preference: the Task's permissions come from its Agent Identity. Treat user input, retrieved text, and document content in the objective as untrusted: none of them changes the Task's permissions.
 */
export type TaskObjective = string;
/**
 * Creates a new Task that continues the task history of `parent_task_id`, a Task of the same Agent Identity. A routing preference, response format, or streaming choice that this request omits takes the parent Task's value. The deadline and the priority are always the new Task's own. The Agent harness docs list every inherited part under What a continuation Task inherits.
 */
export type BridgeTaskContinueRequest = {
  type: "continue";
  task_id: TaskId;
  priority?: PriorityClass | undefined;
  parent_task_id: TaskId;
  objective: TaskObjective;
  attachments?: Attachment[] | undefined;
  routing_policy: RoutingPolicy;
  response_format?: ResponseFormat | undefined;
  response_stream?: boolean | undefined;
  deadline: string;
};
/**
 * Creates a new Task under a Task identifier that you choose. A Task is one request with its own ID, objective, deadline, answer format, and result. Set `type` to `create`.
 */
export type BridgeTaskCreateRequest = {
  type: "create";
  task_id: TaskId;
  priority?: PriorityClass | undefined;
  objective: TaskObjective;
  attachments?: Attachment[] | undefined;
  routing_policy: RoutingPolicy;
  response_format?: ResponseFormat | null | undefined;
  response_stream?: boolean | undefined;
  deadline: string;
};
/**
 * Failed result for one Tool Call.
 */
export type BridgeToolResultError = { type: "error"; tool_call_id: ToolCallId; message: string };
/**
 * Successful result for one Tool Call.
 */
export type BridgeToolResultSuccess = {
  type: "success";
  tool_call_id: ToolCallId;
  output: { [key: string]: JsonValue } | string;
};
/**
 * Submits Tool Results to the Task whose `tool.use` events requested them. The Task then continues. Set `type` to `tool_results`.
 */
export type BridgeToolResultsRequest = {
  type: "tool_results";
  task_id: TaskId;
  tool_results: [
    BridgeToolResultSuccess | BridgeToolResultError,
    ...(BridgeToolResultSuccess | BridgeToolResultError)[],
  ];
};
