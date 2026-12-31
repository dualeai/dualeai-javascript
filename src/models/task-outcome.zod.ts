// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { generatedClosedObjectSchema, generatedFormats, generatedNullable } from "./runtime.js";
import { publicErrorCodeSchema } from "./public-error-code.zod.js";
/**
 * Time when a Task started. A Task ID can be reused after the earlier Task expires, so the Task ID and this time together name one Task. To read that Task, send this time exactly as an earlier answer gave it.
 */
export const taskOutcomeTaskStartedAtSchema = generatedFormats["date-time"].meta({
  format: "date-time",
  description:
    "Time when a Task started. A Task ID can be reused after the earlier Task expires, so the Task ID and this time together name one Task. To read that Task, send this time exactly as an earlier answer gave it.",
});
/**
 * The status of a Task. A status added later names only a Task that is not over.
 */
export const taskOutcomeTaskStatusSchema = z
  .union([
    z.literal("running").meta({
      title: "Running",
      description: "The Task has started, and its end is not recorded yet.",
    }),
    z.literal("completed").meta({
      title: "Completed",
      description: "The Task gave its answer.",
    }),
    z.literal("stopped").meta({
      title: "Stopped",
      description: "The Task was stopped before it gave an answer.",
    }),
    z.literal("failed").meta({
      title: "Failed",
      description: "The Task ended without an answer, or was refused before it started.",
    }),
    z.literal("outcome_not_recorded").meta({
      title: "Outcome not recorded",
      description: "The Task is over, and how it ended is not recorded.",
    }),
  ])
  .meta({
    description: "The status of a Task. A status added later names only a Task that is not over.",
  });
/**
 * The status of a Task, why it failed, and its times.
 */
export const taskOutcomeSchema = generatedClosedObjectSchema({
  status: taskOutcomeTaskStatusSchema,
  public_error_code: generatedNullable(publicErrorCodeSchema).meta({
    description: "Reason the Task failed. Null for any other status, and when no reason is recorded.",
  }),
  started_at: generatedNullable(taskOutcomeTaskStartedAtSchema).meta({
    description: "Time when the Task started. Null when the Task was refused before it started.",
  }),
  ended_at: generatedNullable(
    generatedFormats["date-time"].meta({
      format: "date-time",
    }),
  ).meta({
    description: "Time when the Task ended or was refused. Null while the Task runs, and when its end is not recorded.",
  }),
  task_time_seconds: generatedNullable(z.number().int().gte(0)).meta({
    description:
      "Task time in whole seconds, from the start of the Task to its end. While the Task runs, it is the time so far. Null when the Task never started, or when its end is not recorded.",
  }),
  observed_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time this outcome was read.",
  }),
}).meta({
  title: "TaskOutcome",
  description: "The status of a Task, why it failed, and its times.",
});
export default taskOutcomeSchema;
