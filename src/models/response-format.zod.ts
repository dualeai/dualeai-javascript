// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { generatedClosedObjectSchema, generatedNullable, generatedOptional, generatedRecordSchema } from "./runtime.js";
import { jsonValueSchema } from "./json-value.zod.js";
/**
 * Predefined format for a common response structure.
 */
export const responseFormatPredefinedResponseFormatSchema = z
  .enum(["text", "json", "markdown", "html", "xml", "yaml", "csv"])
  .meta({
    description: "Predefined format for a common response structure.",
  });
export const responseFormatJsonSchemaResponseFormatSchema = generatedClosedObjectSchema({
  json_schema: generatedRecordSchema(z.string(), jsonValueSchema).meta({
    description: "JSON Schema that validates the structured answer.",
    examples: [
      {
        type: "object",
        properties: {
          name: {
            type: "string",
          },
          age: {
            type: "integer",
            minimum: 0,
          },
        },
        required: ["name", "age"],
      },
    ],
  }),
  description: generatedOptional(
    generatedNullable(
      z.string().refine((value) => Array.from(value).length <= 500, "Use 500 characters or fewer"),
    ).meta({
      maxLength: 500,
      description: "Human-readable description of the expected format, or null when none is supplied.",
    }),
  ),
});
/**
 * Format that a Task Result follows.
 */
export const responseFormatSchema = z
  .union([responseFormatPredefinedResponseFormatSchema, responseFormatJsonSchemaResponseFormatSchema])
  .meta({
    title: "ResponseFormat",
    description: "Format that a Task Result follows.",
    examples: [
      "json",
      "markdown",
      {
        json_schema: {
          type: "object",
          properties: {
            invoice_number: {
              type: "string",
            },
            total: {
              type: "number",
            },
            items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  description: {
                    type: "string",
                  },
                  amount: {
                    type: "number",
                  },
                },
              },
            },
          },
          required: ["invoice_number", "total"],
        },
        description: "Invoice data extraction format",
      },
    ],
  });
export default responseFormatSchema;
