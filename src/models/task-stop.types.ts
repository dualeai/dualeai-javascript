// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { GeneratedJsonValue } from "./runtime.js";
import type { TaskId } from "./task-id.types.js";
/**
 * Request to stop a Task.
 */
export type TaskStop = GeneratedJsonValue;
/**
 * Confirms that the caller is allowed to stop this Task. Acceptance does not confirm that the Task exists or still runs. If the Stop takes effect, the Task event stream ends with `task.stopped`.
 */
export type TaskStopAccepted = { task_id: TaskId; accepted_at: string };
/**
 * Requests a Stop of the Task named in the request path.
 */
export type TaskStopRequest = { reason: string };
