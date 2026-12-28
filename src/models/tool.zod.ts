// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { generatedClosedObjectSchema, generatedOptional, generatedRecordSchema } from "./runtime.js";
import { jsonValueSchema } from "./json-value.zod.js";
import { toolNameSchema } from "./tool-name.zod.js";
/**
 * JSON Schema of the Tool's arguments: an object schema that lists its properties and its required property names, and allows no other property.
 */
export const toolParametersSchema = generatedClosedObjectSchema({
  type: z.literal("object"),
  properties: generatedRecordSchema(z.string(), generatedRecordSchema(z.string(), jsonValueSchema)),
  required: z.array(z.string()),
  additionalProperties: z.literal(false),
  $defs: generatedOptional(
    generatedRecordSchema(z.string(), generatedRecordSchema(z.string(), jsonValueSchema)).meta({
      description: "Named subschemas that `$ref` values in this schema point to. Omit when the schema uses no `$ref`.",
    }),
  ),
}).meta({
  description:
    "JSON Schema of the Tool's arguments: an object schema that lists its properties and its required property names, and allows no other property.",
});
/**
 * Definition of a Tool that a model can call: its name, its purpose and the JSON Schema of its arguments.
 */
export const toolSchema = generatedClosedObjectSchema({
  name: toolNameSchema.meta({
    description: "Tool name: 1 to 64 ASCII letters, digits, underscores or hyphens.",
  }),
  description: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 1024, "Use 1024 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 1024,
      description: "Description of the Tool that the model reads.",
    }),
  parameters: toolParametersSchema,
}).meta({
  title: "Tool",
  description:
    "Definition of a Tool that a model can call: its name, its purpose and the JSON Schema of its arguments.",
});
export default toolSchema;
