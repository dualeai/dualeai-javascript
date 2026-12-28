// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { generatedFormats } from "./runtime.js";
/**
 * Library identifier. It stays the same across renames and revisions.
 */
export const libraryIdSchema = generatedFormats["uuid"]
  .refine(
    (value) => new RegExp("^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", "u").test(value),
    "Use the same format as 01935b8a-7fb0-7b6b-93f7-0123456789ab",
  )
  .meta({
    format: "uuid",
    title: "LibraryId",
    description: "Library identifier. It stays the same across renames and revisions.",
    examples: ["01935b8a-7fb0-7b6b-93f7-0123456789ab"],
  });
export default libraryIdSchema;
