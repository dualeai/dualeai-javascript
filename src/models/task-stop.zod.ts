// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { generatedClosedObjectSchema, generatedFormats, generatedJsonSchema } from "./runtime.js";
import { taskIdSchema } from "./task-id.zod.js";
/**
 * Request to stop a Task.
 */
export const taskStopSchema = generatedJsonSchema.meta({
  title: "TaskStop",
  description: "Request to stop a Task.",
});
/**
 * Confirms that the caller is allowed to stop this Task. Acceptance does not confirm that the Task exists or still runs. If the Stop takes effect, the Task event stream ends with `task.stopped`.
 */
export const taskStopTaskStopAcceptedSchema = generatedClosedObjectSchema({
  task_id: taskIdSchema.meta({
    description: "Task named by the accepted Stop request.",
  }),
  accepted_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when Duale AI accepted the Stop request.",
  }),
}).meta({
  title: "TaskStopAccepted",
  description:
    "Confirms that the caller is allowed to stop this Task. Acceptance does not confirm that the Task exists or still runs. If the Stop takes effect, the Task event stream ends with `task.stopped`.",
  examples: [
    {
      task_id: "task-12345678901234567890",
      accepted_at: "2026-08-11T10:00:05Z",
    },
  ],
});
/**
 * Requests a Stop of the Task named in the request path.
 */
export const taskStopTaskStopRequestSchema = generatedClosedObjectSchema({
  reason: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 500, "Use 500 characters or fewer")
    .refine((value) => value === "" || new RegExp("^[^\\u0000]*$", "u").test(value), "Remove the null character")
    .meta({
      minLength: 1,
      maxLength: 500,
      description: "Why the caller requests a Stop. The text is returned only if the Stop takes effect.",
      examples: ["Wrong document supplied", "Cost ceiling reached"],
    }),
}).meta({
  title: "TaskStopRequest",
  description: "Requests a Stop of the Task named in the request path.",
  examples: [
    {
      reason: "Wrong document supplied",
    },
  ],
});
export default taskStopSchema;
