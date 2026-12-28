// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
/**
 * Identifier of a Task, chosen by the caller or the SDK. A Task is one request with its own ID, objective, deadline, answer format, and result.
 */
export const taskIdSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 10, "Enter at least 10 characters")
  .refine((value) => Array.from(value).length <= 128, "Use 128 characters or fewer")
  .refine(
    (value) => value === "" || new RegExp("^[a-zA-Z0-9_-]+$", "u").test(value),
    "Use the same format as task-12345678901234567890",
  )
  .meta({
    minLength: 10,
    maxLength: 128,
    title: "TaskId",
    description:
      "Identifier of a Task, chosen by the caller or the SDK. A Task is one request with its own ID, objective, deadline, answer format, and result.",
    examples: ["task-12345678901234567890", "req-abcdef123456"],
  });
export default taskIdSchema;
