// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { JsonValue } from "./json-value.types.js";
import type { ToolName } from "./tool-name.types.js";
/**
 * JSON Schema of the Tool's arguments: an object schema that lists its properties and its required property names, and allows no other property.
 */
export type Parameters = {
  type: "object";
  properties: { [key: string]: { [key: string]: JsonValue } };
  required: string[];
  additionalProperties: false;
  $defs?: { [key: string]: { [key: string]: JsonValue } } | undefined;
};
/**
 * Definition of a Tool that a model can call: its name, its purpose and the JSON Schema of its arguments.
 */
export type Tool = { name: ToolName; description: string; parameters: Parameters };
