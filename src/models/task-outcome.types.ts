// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { PublicErrorCode } from "./public-error-code.types.js";
/**
 * Time when a Task started. A Task ID can be reused after the earlier Task expires, so the Task ID and this time together name one Task. To read that Task, send this time exactly as an earlier answer gave it.
 */
export type TaskStartedAt = string;
/**
 * The status of a Task. A status added later names only a Task that is not over.
 */
export type TaskStatus = "running" | "completed" | "stopped" | "failed" | "outcome_not_recorded";
/**
 * The status of a Task, why it failed, and its times.
 */
export type TaskOutcome = {
  status: TaskStatus;
  public_error_code: PublicErrorCode | null;
  started_at: TaskStartedAt | null;
  ended_at: string | null;
  task_time_seconds: number | null;
  observed_at: string;
};
