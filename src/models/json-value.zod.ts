// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import type { JsonValue } from "./json-value.types.js";
import { generatedNullable, generatedNumberSchema, generatedRecordSchema } from "./runtime.js";
/**
 * Any JSON value.
 */
export const jsonValueSchema: z.ZodType<JsonValue> = generatedNullable(
  z.union([
    z.string(),
    z.number().int(),
    generatedNumberSchema,
    z.boolean(),
    z.array(
      z
        .lazy(() => jsonValueSchema)
        .meta({
          title: "JsonValue",
          description: "Any JSON value.",
        }),
    ),
    generatedRecordSchema(
      z.string(),
      z
        .lazy(() => jsonValueSchema)
        .meta({
          title: "JsonValue",
          description: "Any JSON value.",
        }),
    ),
  ]),
).meta({
  title: "JsonValue",
  description: "Any JSON value.",
});
export default jsonValueSchema;
