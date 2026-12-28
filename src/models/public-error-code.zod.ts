// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
/**
 * Error codes that a public API response or Task event can carry.
 */
export const publicErrorCodeSchema = z
  .union([
    z.literal("ANALYTICS_RESULT_TOO_LARGE").meta({
      title: "Analytics Result Too Large",
      description:
        "The requested Analytics result exceeds its response limit. Select a smaller time window or content range.",
    }),
    z.literal("AUTHENTICATION_FAILED").meta({
      title: "Authentication Failed",
    }),
    z.literal("AUTHORIZATION_FAILED").meta({
      title: "Authorization Failed",
    }),
    z.literal("BAD_REQUEST").meta({
      title: "Bad Request",
    }),
    z.literal("BILLING_LIMIT_EXCEEDED").meta({
      title: "Insufficient Balance",
      description:
        "Duale AI did not start the Task because the prepaid wallet had an insufficient balance. Reload the wallet, and a new Task with the same request can start.",
    }),
    z.literal("CONFLICT").meta({
      title: "Conflict",
    }),
    z.literal("CONTENT_FILTERED").meta({
      title: "No Acceptable Model Response",
      description:
        "No model in your pool produced an acceptable response: each declined the request, or its provider filtered the output. Change the request or check your providers' content filters.",
    }),
    z.literal("CONTINUATION_UNAVAILABLE").meta({
      title: "Continuation Unavailable",
      description: "This Task can no longer be continued.",
    }),
    z.literal("CORRUPT_DOCUMENT").meta({
      title: "Corrupt Document",
      description:
        "The file is damaged, so Duale AI cannot read it. Save or export the file again from the application that created it, then upload the new copy.",
    }),
    z.literal("COUPON_NOT_VALID").meta({
      title: "Coupon Not Valid",
      description: "This code is not valid.",
    }),
    z.literal("DOCUMENT_PROCESSING_FAILED").meta({
      title: "Document Processing Failed",
      description: "A fault in Duale AI, not in the file, caused the failure.",
    }),
    z.literal("DOCUMENT_PURGED").meta({
      title: "Document Purged",
    }),
    z.literal("DOCUMENT_TAGS_TOO_LARGE").meta({
      title: "Document Tags Too Large",
    }),
    z.literal("DOCUMENT_TOO_LARGE").meta({
      title: "Document Too Large",
      description:
        "The file is too large or too complex to read. Upload a smaller or simpler version, or split it into several files.",
    }),
    z.literal("DOCUMENT_UPLOAD_CANCELLED").meta({
      title: "Upload Cancelled",
      description: "The document was deleted while it was still queued, so it was not added.",
    }),
    z.literal("DOCUMENT_UPLOAD_TOO_LARGE").meta({
      title: "Document Upload Too Large",
    }),
    z.literal("ENCRYPTED_DOCUMENT").meta({
      title: "Encrypted Document",
      description: "The file is protected by a password, so Duale AI cannot read it. Remove the protection.",
    }),
    z.literal("EXPIRED_UPLOAD").meta({
      title: "Upload Expired",
      description: "The document had not started processing 24 hours after its upload started, so it was not added.",
    }),
    z.literal("EXTRACTION_FAILED").meta({
      title: "Extraction Failed",
      description:
        "Duale AI failed to read any content in this file. Check that the file opens in the application that created it, then fix or convert the file and upload the result.",
    }),
    z.literal("FORMAT_UNSUPPORTED").meta({
      title: "Format Unsupported",
      description:
        "Duale AI does not read this type of file. Convert the file to a supported type, then upload the result.",
    }),
    z.literal("GONE").meta({
      title: "Gone",
    }),
    z.literal("HASH_MISMATCH").meta({
      title: "Hash Mismatch",
      description:
        "The uploaded bytes do not match the SHA-256 hash declared for the file. Upload the file again from an unchanged copy.",
    }),
    z.literal("INTERNAL_ERROR").meta({
      title: "Internal Error",
      description: "A fault in Duale AI, not in the request, caused the failure.",
    }),
    z.literal("LIBRARY_ACCESS_REVOKED").meta({
      title: "Library Access Revoked",
      description:
        "The identity that uploaded the file lost write access to the Library while the document was being added. Ask an administrator to restore that access.",
    }),
    z.literal("LIBRARY_DELETED").meta({
      title: "Library Deleted",
      description:
        "The Library was deleted. A document that was still being added to it was not added. Upload that document's file, or send the request, to an active Library.",
    }),
    z.literal("LLM_CONFIG_CONTEXT_TOO_SMALL").meta({
      title: "Model Context Window Too Small",
      description:
        "No model configured for this tenant has a context window that fits the request, or the Tool Results that its work gathered. A Tool Result is what the Tool returns to the Task. Add a model with a larger context window to the configuration, or send a smaller request.",
    }),
    z.literal("LLM_CONFIG_UNAVAILABLE").meta({
      title: "LLM Configuration Unavailable",
      description: "No configured model can process this request.",
    }),
    z.literal("LLM_NO_PROGRESS").meta({
      title: "Model Made No Progress",
      description:
        "The model did not reach an answer. Continue the Task with a narrower objective or a more capable model.",
    }),
    z.literal("LLM_PROVIDERS_UNAVAILABLE").meta({
      title: "Model Providers Unavailable",
      description: "The configured model providers were unavailable.",
    }),
    z.literal("MALWARE_DETECTED").meta({
      title: "Malware Detected",
      description:
        "Duale AI found malware in this file, so it will not read it. Check the file at its source, then upload a clean copy.",
    }),
    z.literal("METHOD_NOT_ALLOWED").meta({
      title: "Method Not Allowed",
    }),
    z.literal("NOT_ACCEPTABLE").meta({
      title: "Not Acceptable",
    }),
    z.literal("NOT_FOUND").meta({
      title: "Not Found",
    }),
    z.literal("NO_READABLE_CONTENT").meta({
      title: "No Readable Content",
      description:
        "Duale AI found no text or picture to read in this file, for example because its pages are blank. Upload a version of the file that holds text or pictures.",
    }),
    z.literal("PARENT_TASK_NOT_FOUND").meta({
      title: "Parent Task Not Found",
      description: "The Task to continue is older than 30 days, so it can no longer be continued.",
    }),
    z.literal("PARENT_TASK_UNAVAILABLE").meta({
      title: "Parent Task Unavailable",
      description:
        "The Task to continue is not available. Either it has not produced usable work yet, or no Task with this identifier exists for this Agent Identity.",
    }),
    z.literal("PROCESSING_TIMEOUT").meta({
      title: "Processing Timeout",
      description:
        "Duale AI ran out of time while it read the requested data or the file. For requested data, select a smaller time window or content range. For a file, upload a smaller or simpler version.",
    }),
    z.literal("RATE_LIMIT_EXCEEDED").meta({
      title: "Rate Limit Exceeded",
    }),
    z.literal("REQUEST_BLOCKED").meta({
      title: "Request Blocked",
      description: "A safety check blocked the request. Continue the Task with a changed request.",
    }),
    z.literal("REQUEST_BODY_TOO_LARGE").meta({
      title: "Request Body Too Large",
    }),
    z.literal("RESERVED_TOOL_NAME").meta({
      title: "Reserved Tool Name",
    }),
    z.literal("RESULT_UNAVAILABLE").meta({
      title: "Result Unavailable",
      description:
        "The Task did not produce its result. To get it, continue the Task within 30 days after it was submitted.",
    }),
    z.literal("SERVICE_UNAVAILABLE").meta({
      title: "Service Unavailable",
    }),
    z.literal("SIZE_MISMATCH").meta({
      title: "Size Mismatch",
      description:
        "The uploaded bytes do not match the size declared for the file. Upload the file again from an unchanged copy.",
    }),
    z.literal("TAGS_TOO_LARGE").meta({
      title: "Validation Error",
    }),
    z.literal("TASK_DEADLINE_EXCEEDED").meta({
      title: "Task Deadline Exceeded",
      description:
        "The Task did not answer in time for its deadline. Continue it, or submit a new Task, with a later deadline.",
    }),
    z.literal("TASK_EXPIRED").meta({
      title: "Task Expired",
      description: "Tasks expire 30 days after they are submitted.",
    }),
    z.literal("TASK_STOPPED").meta({
      title: "Task Stopped",
      description:
        "The Task was stopped. If the prepaid wallet ran out while the Task ran, reload the wallet. Continuing the Task starts a new Task from the stopped Task's history.",
    }),
    z.literal("TOOL_SCHEMA_TOO_LARGE").meta({
      title: "Tool Schema Too Large",
    }),
    z.literal("TOO_MANY_TOOLS").meta({
      title: "Too Many Tools",
    }),
    z.literal("UNSUPPORTED_MEDIA_TYPE").meta({
      title: "Unsupported Media Type",
    }),
    z.literal("UPLOAD_SESSION_EXPIRED").meta({
      title: "Upload Session Expired",
    }),
    z.literal("VALIDATION_ERROR").meta({
      title: "Validation Error",
    }),
  ])
  .meta({
    title: "PublicErrorCode",
    description: "Error codes that a public API response or Task event can carry.",
  });
export default publicErrorCodeSchema;
