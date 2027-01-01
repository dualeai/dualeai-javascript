// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
/**
 * Name of a Tool.
 */
export const toolNameSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 1, "Enter a value")
  .refine((value) => Array.from(value).length <= 64, "Use 64 characters or fewer")
  .refine((value) => value === "" || new RegExp("^[a-zA-Z0-9_-]+$", "u").test(value), "Use a valid format")
  .meta({
    minLength: 1,
    maxLength: 64,
    title: "ToolName",
    description: "Name of a Tool.",
  });
export default toolNameSchema;
