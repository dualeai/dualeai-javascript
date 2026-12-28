// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
/**
 * Identifier that pairs a Tool Call with its Tool Result. It has 1 to 64 ASCII letters, digits, underscores, or hyphens. The identifier can repeat, so read it together with its Task.
 */
export const toolCallIdSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 1, "Enter a value")
  .refine((value) => Array.from(value).length <= 64, "Use 64 characters or fewer")
  .refine(
    (value) => value === "" || new RegExp("^[a-zA-Z0-9_-]+$", "u").test(value),
    "Use the same format as call-0001",
  )
  .meta({
    minLength: 1,
    maxLength: 64,
    title: "ToolCallId",
    description:
      "Identifier that pairs a Tool Call with its Tool Result. It has 1 to 64 ASCII letters, digits, underscores, or hyphens. The identifier can repeat, so read it together with its Task.",
    examples: ["call-0001", "call-0002"],
  });
export default toolCallIdSchema;
