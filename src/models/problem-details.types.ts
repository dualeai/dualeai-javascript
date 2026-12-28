// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { ProblemError } from "./problem-error.types.js";
/**
 * Human-readable explanation specific to this occurrence.
 */
export type ProblemDetailsDetail = string;
/**
 * Broad failure category for diagnostics and application error handling.
 */
export type ErrorCategory = "transient" | "upstream" | "integrity" | "config";
/**
 * Broad failure category for diagnostics and application error handling.
 */
export type ProblemDetailsErrorCategory = ErrorCategory | null;
/**
 * URI or path that identifies this specific occurrence, typically the request path or a resource ID.
 */
export type ProblemDetailsInstance = string | null;
/**
 * True when a tenant administrator must change the account or configuration before the operation can succeed.
 */
export type ProblemDetailsOwnerActionRequired = boolean | null;
/**
 * Identifier of the request.
 */
export type ProblemDetailsRequestId = string | null;
/**
 * Seconds to wait before you retry.
 */
export type ProblemDetailsRetryAfterSeconds = number | null;
/**
 * Whether retrying this operation might succeed. When it is null, Duale AI cannot tell, so treat the failure as not retryable.
 */
export type ProblemDetailsRetryable = boolean | null;
/**
 * Identifier of the failed operation.
 */
export type ProblemDetailsSpanId = string | null;
/**
 * HTTP status code.
 */
export type ProblemDetailsStatus = number;
/**
 * Stable human-readable summary of the error type.
 */
export type ProblemDetailsTitle = string;
/**
 * Trace ID of a request or an operation. Quote it when you contact support.
 */
export type TraceId = string;
/**
 * Identifier of the failed request.
 */
export type ProblemDetailsTraceId = TraceId | null;
/**
 * URI identifying the problem type (RFC 9457). 'about:blank' means no dedicated problem type.
 */
export type ProblemDetailsType = string;
/**
 * RFC 9457 Problem Details returned by Duale AI HTTP responses and Task error events.
 */
export type ProblemDetails = {
  type?: ProblemDetailsType | undefined;
  title: ProblemDetailsTitle;
  status: ProblemDetailsStatus;
  detail: ProblemDetailsDetail;
  instance?: ProblemDetailsInstance | undefined;
  error_code: string;
  errors?: ProblemError[] | undefined;
  retryable?: ProblemDetailsRetryable | undefined;
  retry_after_seconds?: ProblemDetailsRetryAfterSeconds | undefined;
  owner_action_required?: ProblemDetailsOwnerActionRequired | undefined;
  error_category?: ProblemDetailsErrorCategory | undefined;
  request_id?: ProblemDetailsRequestId | undefined;
  trace_id?: ProblemDetailsTraceId | undefined;
  span_id?: ProblemDetailsSpanId | undefined;
  [key: string]: unknown;
};
