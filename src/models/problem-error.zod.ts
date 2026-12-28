// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { generatedClosedObjectSchema, generatedNullable, generatedOptional } from "./runtime.js";
/**
 * One entry of `ProblemDetails.errors[]`, with guidance for AI agents.
 */
export const problemErrorSchema = generatedClosedObjectSchema({
  message: z
    .string()
    .refine((value) => Array.from(value).length <= 1000, "Use 1000 characters or fewer")
    .meta({
      maxLength: 1000,
      description: "Human-readable error message.",
    }),
  details: z
    .string()
    .refine((value) => Array.from(value).length <= 4000, "Use 4000 characters or fewer")
    .meta({
      maxLength: 4000,
      description: "Technical explanation of the error.",
    }),
  field: generatedOptional(
    generatedNullable(z.string()).meta({
      description: "Path of the invalid field in a validation error, for example 'body.email'.",
      default: null,
    }),
  ),
  ai_hints: generatedOptional(
    generatedNullable(
      z.string().refine((value) => Array.from(value).length <= 2000, "Use 2000 characters or fewer"),
    ).meta({
      maxLength: 2000,
      description: "Guidance that helps an AI agent resolve the error.",
      default: null,
    }),
  ),
}).meta({
  title: "ProblemError",
  description: "One entry of `ProblemDetails.errors[]`, with guidance for AI agents.",
});
export default problemErrorSchema;
