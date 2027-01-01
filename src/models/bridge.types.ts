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
import type { ToolName } from "./tool-name.types.js";
/**
 * Public HTTP, SSE and WebSocket contracts for creating and continuing Tasks, and for running SDK Tools for an Agent Identity. SDK Tools are your own functions, which an SDK Tool Host runs.
 */
export type Bridge = GeneratedJsonValue;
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
 * SSE envelope for one Task event. The `data.type` value identifies the payload shape.
 */
export type BridgeSSEEvent = {
  id: string;
  data:
    | BridgeContentDeltaResponse
    | BridgeContentResetResponse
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
 * One SDK Tool that a host provides: its definition and its time limit.
 */
export type RegisteredTool = { tool: Tool; timeout_seconds: number };
/**
 * A person or a service account that wrote to a Task, as Duale AI verified it.
 */
export type TaskParticipant = { id: string };
/**
 * An SDK Tool that this host gets no Tool Call for, because several of its runs in a row gave no result.
 */
export type ToolCircuit = { agent_id: AgentId; tool_name: ToolName; remaining_ms: number };
/**
 * Number that this host gives to the registration. It stays the same in every message and on every connection, and no other registration of this host ever has it.
 */
export type ToolRegistrationRegistration = number;
/**
 * One registration, or the whole connection, is over.
 */
export type ToolHostClosed = {
  type: "closed";
  registration: ToolRegistrationRegistration | null;
  problem: ProblemDetails | null;
};
/**
 * Number of this run of the Tool Call. The first run is 1.
 */
export type ToolRunRun = number;
/**
 * Identifier of the Tool Call. It is the same in every run of the Tool Call, and no other Tool Call has it.
 */
export type ToolRunToolCallId = ToolCallId;
/**
 * This host is ready to start an offered run. Start it only after `start` names it.
 */
export type ToolHostConfirm = { type: "confirm"; tool_call_id: ToolRunToolCallId; run: ToolRunRun };
/**
 * Place of this message among every `hello` and every `heartbeat` that this host sent: 1, then 2. A new connection goes on from the last number.
 */
export type ToolHostHelloNumber = number;
/**
 * One run of a Tool Call.
 */
export type ToolRun = { tool_call_id: ToolRunToolCallId; run: ToolRunRun };
/**
 * Every run that this host still has, from its `confirm` to its `receipt`. Leave out a run that `stop` named, even when its function still runs.
 */
export type ToolHostHelloRuns = ToolRun[];
/**
 * This host still runs. Duale AI answers at once. Without an answer, open a new connection.
 */
export type ToolHostHeartbeat = { type: "heartbeat"; number: ToolHostHelloNumber; runs: ToolHostHelloRuns };
/**
 * Answer to a heartbeat.
 */
export type ToolHostHeartbeatAnswer = { type: "heartbeat"; number: ToolHostHelloNumber; open_circuits: ToolCircuit[] };
/**
 * Send a heartbeat now.
 */
export type ToolHostHeartbeatRequest = { type: "heartbeat_request" };
/**
 * Identifier of the set of SDK Tools, as an earlier answer gave it. Every host of the Agent Identity with the same set can use it.
 */
export type ToolRegistrationToolsId = string;
/**
 * SDK Tools that a host provides for one Agent Identity.
 */
export type ToolRegistration = {
  registration: ToolRegistrationRegistration;
  agent_id: AgentId;
  task_id?: TaskId | undefined;
  tools?: [RegisteredTool, ...RegisteredTool[]] | undefined;
  tools_id?: ToolRegistrationToolsId | undefined;
};
/**
 * First message of each connection: what this host is, what it provides, and what it still runs. Duale AI answers each run in `runs` with `start`, `stop`, or the `receipt` of its result. An offered run that `runs` does not name is over: its Tool Call is offered again at once, to any host.
 */
export type ToolHostHello = {
  type: "hello";
  process_id: string;
  machine_name: string;
  number: ToolHostHelloNumber;
  registrations: ToolRegistration[];
  runs: ToolHostHelloRuns;
};
/**
 * One Tool Call that this host is asked to run. Within 5 seconds, send `confirm`, or a `result` of type `release` when this host cannot run it. Without an answer, another host gets it, and this one might stop getting calls to this Tool for a moment.
 */
export type ToolHostOffer = {
  type: "offer";
  tool_call_id: ToolRunToolCallId;
  run: ToolRunRun;
  registration: ToolRegistrationRegistration;
  task_id: TaskId;
  tool_name: ToolName;
  input: { [key: string]: JsonValue };
  remaining_ms: number;
  started_by: TaskParticipant;
  corrected_by: TaskParticipant[];
};
/**
 * Why a run no longer counts.
 */
export type ToolRunEndReason =
  "answered" | "moved" | "time_limit" | "task_ended" | "access_lost" | "tool_gone" | "hosts_lost" | "unknown";
/**
 * Whether the result of a run counted. Do not send the result again.
 */
export type ToolHostReceipt = {
  type: "receipt";
  tool_call_id: ToolRunToolCallId;
  run: ToolRunRun;
  refused_because: ToolRunEndReason | null;
};
/**
 * Answer to one registration.
 */
export type ToolHostRegistered = {
  type: "registered";
  registration: ToolRegistrationRegistration;
  tools_id: ToolRegistrationToolsId | null;
};
/**
 * Start this run now. It changes nothing for a run that already started.
 */
export type ToolHostStart = { type: "start"; tool_call_id: ToolRunToolCallId; run: ToolRunRun };
/**
 * This run no longer counts. If it started, stop it. If not, do not start it.
 */
export type ToolHostStop = { type: "stop"; tool_call_id: ToolRunToolCallId; run: ToolRunRun; reason: ToolRunEndReason };
/**
 * What Duale AI tells an SDK Tool Host. Ignore a message whose `type` you do not know.
 */
export type ToolHostInstruction =
  | ToolHostRegistered
  | ToolHostOffer
  | ToolHostStart
  | ToolHostStop
  | ToolHostReceipt
  | ToolHostHeartbeatAnswer
  | ToolHostHeartbeatRequest
  | ToolHostClosed;
/**
 * Adds registrations to this connection, or sends the SDK Tools of one that `registered` asked for.
 */
export type ToolHostRegister = { type: "register"; registrations: [ToolRegistration, ...ToolRegistration[]] };
/**
 * The Tool failed. The model reads the message.
 */
export type ToolRunError = { type: "error"; message: string };
/**
 * This host does not finish the Tool Call. Another host can run it.
 */
export type ToolRunRelease = { type: "release"; may_have_acted: boolean };
/**
 * The Tool returned a value.
 */
export type ToolRunSuccess = { type: "success"; output: { [key: string]: JsonValue } | string };
/**
 * How one run ended. Send it as soon as the run ends, then once more on each new connection until its `receipt` comes.
 */
export type ToolHostResult = {
  type: "result";
  tool_call_id: ToolRunToolCallId;
  run: ToolRunRun;
  result: ToolRunSuccess | ToolRunError | ToolRunRelease;
};
/**
 * How many Tool Calls this host can start. Send it after each `hello`, and each time that the number changes.
 */
export type ToolHostSlots = { type: "slots"; offers_allowed: number; stopping: boolean };
/**
 * Ends one registration. Send it when the host has no run left for it.
 */
export type ToolHostUnregister = { type: "unregister"; registration: ToolRegistrationRegistration };
/**
 * What an SDK Tool Host tells Duale AI. An SDK Tool Host, or host, is one running process that provides SDK Tools. It opens a WebSocket connection and sends `hello` first. Then it sends a `heartbeat` every 3 seconds while it has a run, and every 20 seconds otherwise. When a host with runs sends nothing for 10 seconds, its Tool Calls go to another host.
 */
export type ToolHostMessage =
  | ToolHostHello
  | ToolHostRegister
  | ToolHostUnregister
  | ToolHostSlots
  | ToolHostConfirm
  | ToolHostResult
  | ToolHostHeartbeat;
/**
 * Size of one message of an SDK Tool Host, in bytes. Duale AI closes the connection of a host that sends a larger one.
 */
export type ToolHostMessageBytes = number;
/**
 * Size of one WebSocket message, in bytes, in both directions. A larger message travels in binary pieces of exactly the maximum, and a smaller piece, even empty, ends it.
 */
export type ToolHostPieceBytes = number;
/**
 * Length of the output of an SDK Tool, in characters. An object counts as its JSON text, where an accented letter counts as six characters.
 */
export type ToolRunOutputCharacters = number;
/**
 * Number of objects and lists that the output of an SDK Tool holds inside one another.
 */
export type ToolRunOutputLevels = number;
