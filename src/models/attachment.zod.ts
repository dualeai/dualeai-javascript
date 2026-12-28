// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { generatedClosedObjectSchema } from "./runtime.js";
/**
 * Document attached to a Task: the key that links it to an uploaded document, its filename, and its description for the model.
 */
export const attachmentSchema = generatedClosedObjectSchema({
  key: z.string().meta({
    description: "Key that links this Task attachment to its upload receipt. The developer or the SDK chooses it.",
  }),
  filename: z.string().meta({
    description: "Original filename.",
  }),
  description: z
    .string()
    .refine((value) => Array.from(value).length <= 500, "Use 500 characters or fewer")
    .meta({
      maxLength: 500,
      description: "Description of the attachment that the model reads.",
    }),
}).meta({
  title: "Attachment",
  description:
    "Document attached to a Task: the key that links it to an uploaded document, its filename, and its description for the model.",
});
export default attachmentSchema;
