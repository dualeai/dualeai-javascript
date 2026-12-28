// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { generatedNullable, generatedOpenObjectSchema, generatedOptional } from "./runtime.js";
import { problemErrorSchema } from "./problem-error.zod.js";
/**
 * Human-readable explanation specific to this occurrence.
 */
export const problemDetailsProblemDetailsDetailSchema = z
  .string()
  .refine((value) => Array.from(value).length <= 1000, "Use 1000 characters or fewer")
  .meta({
    maxLength: 1000,
    description: "Human-readable explanation specific to this occurrence.",
  });
/**
 * Broad failure category for diagnostics and application error handling.
 */
export const problemDetailsErrorCategorySchema = z.enum(["transient", "upstream", "integrity", "config"]).meta({
  description: "Broad failure category for diagnostics and application error handling.",
});
/**
 * Broad failure category for diagnostics and application error handling.
 */
export const problemDetailsProblemDetailsErrorCategorySchema = generatedNullable(
  problemDetailsErrorCategorySchema,
).meta({
  description: "Broad failure category for diagnostics and application error handling.",
  default: null,
});
/**
 * URI or path that identifies this specific occurrence, typically the request path or a resource ID.
 */
export const problemDetailsProblemDetailsInstanceSchema = generatedNullable(z.string()).meta({
  description: "URI or path that identifies this specific occurrence, typically the request path or a resource ID.",
  default: null,
});
/**
 * True when a tenant administrator must change the account or configuration before the operation can succeed.
 */
export const problemDetailsProblemDetailsOwnerActionRequiredSchema = generatedNullable(z.boolean()).meta({
  description:
    "True when a tenant administrator must change the account or configuration before the operation can succeed.",
  default: null,
});
/**
 * Identifier of the request.
 */
export const problemDetailsProblemDetailsRequestIdSchema = generatedNullable(z.string()).meta({
  description: "Identifier of the request.",
  default: null,
});
/**
 * Seconds to wait before you retry.
 */
export const problemDetailsProblemDetailsRetryAfterSecondsSchema = generatedNullable(
  z.number().int().gte(0).lte(3600),
).meta({
  description: "Seconds to wait before you retry.",
  default: null,
});
/**
 * Whether retrying this operation might succeed. When it is null, Duale AI cannot tell, so treat the failure as not retryable.
 */
export const problemDetailsProblemDetailsRetryableSchema = generatedNullable(z.boolean()).meta({
  description:
    "Whether retrying this operation might succeed. When it is null, Duale AI cannot tell, so treat the failure as not retryable.",
  default: null,
});
/**
 * Identifier of the failed operation.
 */
export const problemDetailsProblemDetailsSpanIdSchema = generatedNullable(
  z
    .string()
    .refine((value) => Array.from(value).length >= 16, "Enter at least 16 characters")
    .refine((value) => Array.from(value).length <= 16, "Use 16 characters or fewer")
    .refine((value) => value === "" || new RegExp("^[0-9a-f]{16}$", "u").test(value), "Use a valid format")
    .refine((value) => !new RegExp("^0+$", "u").test(value), "Use a value that is not reserved")
    .meta({
      minLength: 16,
      maxLength: 16,
    }),
).meta({
  description: "Identifier of the failed operation.",
  default: null,
});
/**
 * HTTP status code.
 */
export const problemDetailsProblemDetailsStatusSchema = z.number().int().gte(100).lte(599).meta({
  description: "HTTP status code.",
});
/**
 * Stable human-readable summary of the error type.
 */
export const problemDetailsProblemDetailsTitleSchema = z
  .string()
  .refine((value) => Array.from(value).length <= 200, "Use 200 characters or fewer")
  .meta({
    maxLength: 200,
    description: "Stable human-readable summary of the error type.",
  });
/**
 * Trace ID of a request or an operation. Quote it when you contact support.
 */
export const problemDetailsTraceIdSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 32, "Enter at least 32 characters")
  .refine((value) => Array.from(value).length <= 32, "Use 32 characters or fewer")
  .refine((value) => value === "" || new RegExp("^[0-9a-f]{32}$", "u").test(value), "Use a valid format")
  .refine((value) => !new RegExp("^0+$", "u").test(value), "Use a value that is not reserved")
  .meta({
    minLength: 32,
    maxLength: 32,
    description: "Trace ID of a request or an operation. Quote it when you contact support.",
  });
/**
 * Identifier of the failed request.
 */
export const problemDetailsProblemDetailsTraceIdSchema = generatedNullable(problemDetailsTraceIdSchema).meta({
  description: "Identifier of the failed request.",
  default: null,
});
/**
 * URI identifying the problem type (RFC 9457). 'about:blank' means no dedicated problem type.
 */
export const problemDetailsProblemDetailsTypeSchema = z.string().meta({
  description: "URI identifying the problem type (RFC 9457). 'about:blank' means no dedicated problem type.",
  default: "about:blank",
});
/**
 * RFC 9457 Problem Details returned by Duale AI HTTP responses and Task error events.
 */
export const problemDetailsSchema = generatedOpenObjectSchema({
  type: generatedOptional(problemDetailsProblemDetailsTypeSchema),
  title: problemDetailsProblemDetailsTitleSchema,
  status: problemDetailsProblemDetailsStatusSchema,
  detail: problemDetailsProblemDetailsDetailSchema,
  instance: generatedOptional(problemDetailsProblemDetailsInstanceSchema),
  error_code: z
    .string()
    .refine(
      (value) => new RegExp("^[A-Z][A-Z0-9_]*$", "u").test(value),
      "Use the same format as TASK_DEADLINE_EXCEEDED",
    )
    .meta({
      description:
        "Machine-readable error code, for example `TASK_DEADLINE_EXCEEDED` or `BILLING_LIMIT_EXCEEDED`. SDK consumers branch on this code.",
      examples: [
        "TASK_DEADLINE_EXCEEDED",
        "BILLING_LIMIT_EXCEEDED",
        "VALIDATION_ERROR",
        "AUTHORIZATION_FAILED",
        "NOT_FOUND",
        "INTERNAL_ERROR",
      ],
    }),
  errors: generatedOptional(
    z.array(problemErrorSchema).meta({
      description: "Breakdown of the error. Each entry adds context: a field path and `ai_hints`.",
      default: [],
    }),
  ),
  retryable: generatedOptional(problemDetailsProblemDetailsRetryableSchema),
  retry_after_seconds: generatedOptional(problemDetailsProblemDetailsRetryAfterSecondsSchema),
  owner_action_required: generatedOptional(problemDetailsProblemDetailsOwnerActionRequiredSchema),
  error_category: generatedOptional(problemDetailsProblemDetailsErrorCategorySchema),
  request_id: generatedOptional(problemDetailsProblemDetailsRequestIdSchema),
  trace_id: generatedOptional(problemDetailsProblemDetailsTraceIdSchema),
  span_id: generatedOptional(problemDetailsProblemDetailsSpanIdSchema),
}).meta({
  title: "ProblemDetails",
  description: "RFC 9457 Problem Details returned by Duale AI HTTP responses and Task error events.",
});
export default problemDetailsSchema;
