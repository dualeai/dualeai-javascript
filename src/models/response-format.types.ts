// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { JsonValue } from "./json-value.types.js";
/**
 * Predefined format for a common response structure.
 */
export type PredefinedResponseFormat = "text" | "json" | "markdown" | "html" | "xml" | "yaml" | "csv";
export type JsonSchemaResponseFormat = {
  json_schema: { [key: string]: JsonValue };
  description?: string | null | undefined;
};
/**
 * Format that a Task Result follows.
 */
export type ResponseFormat = PredefinedResponseFormat | JsonSchemaResponseFormat;
