// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { authzAuthzGrantInputSchema } from "./authz.zod.js";
import { documentIdSchema } from "./document-id.zod.js";
import {
  generatedClosedObjectSchema,
  generatedFormats,
  generatedJsonSchema,
  generatedNullable,
  generatedNumberSchema,
  generatedOpenObjectSchema,
  generatedOptional,
  generatedRecordSchema,
} from "./runtime.js";
import { libraryIdSchema } from "./library-id.zod.js";
import { problemDetailsTraceIdSchema } from "./problem-details.zod.js";
/**
 * Models for working with Libraries and their documents.
 */
export const librarySchema = generatedJsonSchema.meta({
  title: "Libraries",
  description: "Models for working with Libraries and their documents.",
});
/**
 * Identity and current metadata of a Library. A Library is a collection of documents.
 */
export const libraryLibrarySchema = generatedClosedObjectSchema({
  id: libraryIdSchema.meta({
    description: "Stable Library identifier. It does not change when the path changes.",
  }),
  current_path: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 300, "Use 300 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 300,
      description:
        "Current free-form folder path. It can contain slash-separated segments and can be changed. Permissions name the path, and several Libraries can share one path and its permissions.",
    }),
  current_tags: generatedRecordSchema(
    z.string(),
    z.union([z.string(), z.number().int(), generatedNumberSchema, z.boolean()]),
  ).meta({
    description:
      "Current tags. Values must be strings, integers, numbers, or booleans. The serialized object must not exceed 4 KiB.",
  }),
  created_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when the Library was created.",
  }),
  deleted_at: generatedNullable(generatedFormats["date-time"]).meta({
    format: "date-time",
    description: "Time when the Library was deleted, or null while it is active.",
  }),
}).meta({
  description: "Identity and current metadata of a Library. A Library is a collection of documents.",
});
/**
 * Creates a Library at the requested path, or returns an active Library that already uses that path. The caller needs `library:write` on that path. Paths are not unique: Libraries at the same path share that path's permissions.
 */
export const libraryLibraryCreateRequestSchema = generatedClosedObjectSchema({
  path: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 300, "Use 300 characters or fewer")
    .refine((value) => value === "" || new RegExp("^[^{}*]*$", "u").test(value), "Use a valid format")
    .meta({
      minLength: 1,
      maxLength: 300,
      description:
        "Initial free-form folder path. It can contain slash-separated segments and does not require a prefix. It cannot contain {, } or *.",
    }),
}).meta({
  description:
    "Creates a Library at the requested path, or returns an active Library that already uses that path. The caller needs `library:write` on that path. Paths are not unique: Libraries at the same path share that path's permissions.",
});
/**
 * Request to delete one Library by its stable identifier.
 */
export const libraryLibraryDeleteRequestSchema = generatedClosedObjectSchema({
  library_id: libraryIdSchema.meta({
    description: "Stable identifier of the Library to delete.",
  }),
}).meta({
  description: "Request to delete one Library by its stable identifier.",
});
/**
 * Receipt for one uploaded file part.
 */
export const libraryLibraryDocumentCreatePartRefSchema = generatedClosedObjectSchema({
  part_number: z.number().int().gte(1).lte(10000).meta({
    description: "1-indexed part number.",
  }),
  etag: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .meta({
      minLength: 1,
      description: "Entity tag returned by the corresponding part upload. Pass it back unchanged.",
    }),
}).meta({
  description: "Receipt for one uploaded file part.",
});
/**
 * Adds an uploaded file to a Library and queues it for ingestion.
 */
export const libraryLibraryDocumentCreateRequestSchema = generatedClosedObjectSchema({
  upload_id: generatedFormats["uuid"].meta({
    format: "uuid",
    description: "Identifier returned when the upload session was created.",
  }),
  filename: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 500, "Use 500 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 500,
      description: "Original filename supplied by the caller.",
    }),
  description: generatedOptional(
    generatedNullable(
      z.string().refine((value) => Array.from(value).length <= 500, "Use 500 characters or fewer"),
    ).meta({
      maxLength: 500,
      description: "Optional description of the document. It does not affect document identity.",
    }),
  ),
  tags: generatedOptional(
    generatedRecordSchema(z.string(), z.union([z.string(), z.number().int(), generatedNumberSchema, z.boolean()])).meta(
      {
        description:
          "Optional tags. Values must be strings, integers, numbers, or booleans. The serialized object must not exceed 4 KiB.",
        default: {},
      },
    ),
  ),
  content_sha256: z
    .string()
    .refine((value) => Array.from(value).length >= 64, "Enter at least 64 characters")
    .refine((value) => Array.from(value).length <= 64, "Use 64 characters or fewer")
    .refine((value) => value === "" || new RegExp("^[0-9a-f]{64}$", "u").test(value), "Use a valid format")
    .meta({
      minLength: 64,
      maxLength: 64,
      description: "Lower-case hex SHA-256 of the uploaded source bytes.",
    }),
  size_bytes: z.number().int().gte(1).meta({
    description: "Uploaded source size in bytes.",
  }),
  parts: z.tuple([libraryLibraryDocumentCreatePartRefSchema], libraryLibraryDocumentCreatePartRefSchema).meta({
    description: "References to the uploaded parts, in order.",
  }),
}).meta({
  description: "Adds an uploaded file to a Library and queues it for ingestion.",
});
/**
 * Request to add one uploaded document to a Library.
 */
export const libraryLibraryDocumentCreateOperationRequestSchema = generatedClosedObjectSchema({
  library_id: libraryIdSchema.meta({
    description: "Stable identifier of the Library that will own the document.",
  }),
  document: libraryLibraryDocumentCreateRequestSchema,
}).meta({
  description: "Request to add one uploaded document to a Library.",
});
/**
 * Receipt for a document accepted for asynchronous ingestion.
 */
export const libraryLibraryDocumentCreateResponseSchema = generatedClosedObjectSchema({
  document_id: documentIdSchema.meta({
    description: "Identifier assigned to the document.",
  }),
  library_id: libraryIdSchema.meta({
    description: "Identifier of the Library that contains the document.",
  }),
  status: z.literal("queued").meta({
    description: "Initial ingestion status: always `queued` for a newly added document.",
  }),
  location: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .meta({
      minLength: 1,
      description:
        "Relative URI reference to read the document and poll its ingestion status. Resolve it against the create or restore request URL. It matches the Location response header.",
    }),
}).meta({
  description: "Receipt for a document accepted for asynchronous ingestion.",
});
/**
 * Requests the deletion of one document by its Library and document identifiers.
 */
export const libraryLibraryDocumentDeleteRequestSchema = generatedClosedObjectSchema({
  library_id: libraryIdSchema.meta({
    description: "Stable identifier of the Library that owns the document.",
  }),
  document_id: documentIdSchema.meta({
    description: "Stable identifier of the document to delete.",
  }),
}).meta({
  description: "Requests the deletion of one document by its Library and document identifiers.",
});
/**
 * Stable code for a document that could not be added. Each code's description says what happened and, when the fix is not obvious, what to change; a failed document's `detail` carries that text.
 */
export const libraryLibraryErrorCodeSchema = z
  .union([
    z.literal("EXPIRED_UPLOAD").meta({
      title: "Upload Expired",
      description: "The document had not started processing 24 hours after its upload started, so it was not added.",
    }),
    z.literal("DOCUMENT_UPLOAD_CANCELLED").meta({
      title: "Upload Cancelled",
      description: "The document was deleted while it was still queued, so it was not added.",
    }),
    z.literal("HASH_MISMATCH").meta({
      title: "Hash Mismatch",
      description:
        "The uploaded bytes do not match the SHA-256 hash declared for the file. Upload the file again from an unchanged copy.",
    }),
    z.literal("SIZE_MISMATCH").meta({
      title: "Size Mismatch",
      description:
        "The uploaded bytes do not match the size declared for the file. Upload the file again from an unchanged copy.",
    }),
    z.literal("FORMAT_UNSUPPORTED").meta({
      title: "Format Unsupported",
      description:
        "Duale AI does not read this type of file. Convert the file to a supported type, then upload the result.",
    }),
    z.literal("CORRUPT_DOCUMENT").meta({
      title: "Corrupt Document",
      description:
        "The file is damaged, so Duale AI cannot read it. Save or export the file again from the application that created it, then upload the new copy.",
    }),
    z.literal("DOCUMENT_TOO_LARGE").meta({
      title: "Document Too Large",
      description:
        "The file is too large or too complex to read. Upload a smaller or simpler version, or split it into several files.",
    }),
    z.literal("ENCRYPTED_DOCUMENT").meta({
      title: "Encrypted Document",
      description: "The file is protected by a password, so Duale AI cannot read it. Remove the protection.",
    }),
    z.literal("EXTRACTION_FAILED").meta({
      title: "Extraction Failed",
      description:
        "Duale AI failed to read any content in this file. Check that the file opens in the application that created it, then fix or convert the file and upload the result.",
    }),
    z.literal("NO_READABLE_CONTENT").meta({
      title: "No Readable Content",
      description:
        "Duale AI found no text or picture to read in this file, for example because its pages are blank. Upload a version of the file that holds text or pictures.",
    }),
    z.literal("PROCESSING_TIMEOUT").meta({
      title: "Processing Timeout",
      description:
        "Duale AI ran out of time while it read the requested data or the file. For requested data, select a smaller time window or content range. For a file, upload a smaller or simpler version.",
    }),
    z.literal("DOCUMENT_PROCESSING_FAILED").meta({
      title: "Document Processing Failed",
      description: "A fault in Duale AI, not in the file, caused the failure.",
    }),
    z.literal("MALWARE_DETECTED").meta({
      title: "Malware Detected",
      description:
        "Duale AI found malware in this file, so it will not read it. Check the file at its source, then upload a clean copy.",
    }),
    z.literal("LIBRARY_DELETED").meta({
      title: "Library Deleted",
      description:
        "The Library was deleted. A document that was still being added to it was not added. Upload that document's file, or send the request, to an active Library.",
    }),
    z.literal("LIBRARY_ACCESS_REVOKED").meta({
      title: "Library Access Revoked",
      description:
        "The identity that uploaded the file lost write access to the Library while the document was being added. Ask an administrator to restore that access.",
    }),
  ])
  .meta({
    description:
      "Stable code for a document that could not be added. Each code's description says what happened and, when the fix is not obvious, what to change; a failed document's `detail` carries that text.",
  });
/**
 * Problem details for a document that could not be added to its Library.
 */
export const libraryLibraryDocumentFailureSchema = generatedOpenObjectSchema({
  type: generatedOptional(
    z.string().meta({
      description: "URI identifying the problem type. 'about:blank' means that no dedicated problem type is available.",
      default: "about:blank",
    }),
  ),
  title: z
    .string()
    .refine((value) => Array.from(value).length <= 200, "Use 200 characters or fewer")
    .meta({
      maxLength: 200,
      description: "Stable human-readable summary of the failure type.",
    }),
  status: z.number().int().gte(100).lte(599).meta({
    description: "HTTP-style status code classifying the failure.",
  }),
  detail: z
    .string()
    .refine((value) => Array.from(value).length <= 1000, "Use 1000 characters or fewer")
    .meta({
      maxLength: 1000,
      description:
        "What happened and, when the fix is not obvious, what to change: the description of `error_code`, the same for every failure with that code.",
    }),
  instance: generatedOptional(
    generatedNullable(z.string()).meta({
      description: "URI or path identifying this specific occurrence.",
      default: null,
    }),
  ),
  error_code: libraryLibraryErrorCodeSchema,
  retryable: z.boolean().meta({
    description: "True when uploading the file again has a chance to succeed.",
  }),
  request_id: generatedNullable(z.string().refine((value) => Array.from(value).length >= 1, "Enter a value")).meta({
    minLength: 1,
    description:
      "ID of the request or the operation that carried the failed work. Quote it with the trace ID when you contact support. Null when no request ID was recorded for the failure.",
  }),
  trace_id: generatedNullable(problemDetailsTraceIdSchema).meta({
    description:
      "Trace ID of the failure. Quote it when you contact support. Null when no trace ID was recorded for the failure.",
  }),
}).meta({
  description: "Problem details for a document that could not be added to its Library.",
});
/**
 * Requests one document by its Library and document identifiers.
 */
export const libraryLibraryDocumentGetRequestSchema = generatedClosedObjectSchema({
  library_id: libraryIdSchema.meta({
    description: "Stable identifier of the Library that owns the document.",
  }),
  document_id: documentIdSchema.meta({
    description: "Stable identifier of the document to read.",
  }),
}).meta({
  description: "Requests one document by its Library and document identifiers.",
});
/**
 * Requests one page of documents from a Library.
 */
export const libraryLibraryDocumentListRequestSchema = generatedClosedObjectSchema({
  library_id: libraryIdSchema.meta({
    description: "Stable identifier of the Library whose documents to list.",
  }),
  limit: z.number().int().gte(1).lte(500).meta({
    description: "Maximum number of documents to return.",
  }),
  cursor: generatedNullable(
    z
      .string()
      .refine((value) => Array.from(value).length >= 1, "Enter a value")
      .refine((value) => Array.from(value).length <= 4096, "Use 4096 characters or fewer"),
  ).meta({
    minLength: 1,
    maxLength: 4096,
    description: "Opaque cursor from the prior page, or null for the first page.",
  }),
}).meta({
  description: "Requests one page of documents from a Library.",
});
/**
 * Document ingestion status. When it is `failed`, `failure` says why.
 */
export const libraryLibraryResponseDocumentStatusSchema = z
  .union([
    z.literal("queued").meta({
      title: "Queued",
      description: "The document was accepted, and its ingestion is waiting to start.",
    }),
    z.literal("processing").meta({
      title: "Processing",
      description: "Document ingestion has started.",
    }),
    z.literal("ready").meta({
      title: "Ready",
      description: "Document ingestion completed.",
    }),
    z.literal("failed").meta({
      title: "Failed",
      description: "Document ingestion ended unsuccessfully.",
    }),
  ])
  .meta({
    description: "Document ingestion status. When it is `failed`, `failure` says why.",
  });
/**
 * Document metadata returned by Library document operations. It reports ingestion in `status`, `progress_pct`, and `failure`. It returns neither the source nor the extracted content.
 */
export const libraryPublicIndexedDocumentSchema = generatedClosedObjectSchema({
  document_id: documentIdSchema.meta({
    description: "Stable document identifier, unique within its Library.",
  }),
  library_id: libraryIdSchema.meta({
    description: "Identifier of the Library that owns this document.",
  }),
  filename: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 500, "Use 500 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 500,
      description: "Name of the uploaded file.",
    }),
  description: generatedNullable(
    z.string().refine((value) => Array.from(value).length <= 500, "Use 500 characters or fewer"),
  ).meta({
    maxLength: 500,
    description: "Description supplied when the document was added, or null when none was supplied.",
  }),
  content_type: generatedNullable(z.string()).meta({
    description:
      "Detected document type. Null until the type is detected during processing, and stays null when the document fails before its type is detected.",
  }),
  size_bytes: z.number().int().gte(0).meta({
    description: "Original file size in bytes.",
  }),
  page_count: generatedNullable(z.number().int().gte(0)).meta({
    description:
      "Number of pages. Null until the pages are counted during processing, and stays null when the document fails before they are counted.",
  }),
  created_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when the document was added to the Library.",
  }),
  deleted_at: generatedNullable(generatedFormats["date-time"]).meta({
    format: "date-time",
    description:
      "Deletion time for a trashed document, or null for a live document. Trashed documents remain restorable for 30 days.",
  }),
  status: libraryLibraryResponseDocumentStatusSchema,
  progress_pct: generatedNullable(z.number().int().gte(0).lte(100)).meta({
    description:
      "Processing progress, from 0 to 100. It is null while the status is `queued`, and 100 when it is `ready`. When the status is `processing` or `failed`, it reports the latest available value.",
  }),
  failure: generatedNullable(libraryLibraryDocumentFailureSchema).meta({
    description:
      "Why the document failed: its code; what happened and, when the fix is not obvious, what to change; and the request and trace IDs to quote to support when they were recorded. Present when `status` is `failed`, and null otherwise.",
  }),
  tags: generatedRecordSchema(
    z.string(),
    z.union([z.string(), z.number().int(), generatedNumberSchema, z.boolean()]),
  ).meta({
    description:
      "Document tags. Values must be strings, integers, numbers, or booleans. The serialized object must not exceed 4 KiB.",
  }),
}).meta({
  description:
    "Document metadata returned by Library document operations. It reports ingestion in `status`, `progress_pct`, and `failure`. It returns neither the source nor the extracted content.",
});
/**
 * One page of Library documents. To get the next page, pass `next_cursor` unchanged.
 */
export const libraryLibraryDocumentPageSchema = generatedClosedObjectSchema({
  documents: z.array(libraryPublicIndexedDocumentSchema).max(500).meta({
    maxItems: 500,
    description: "Documents on this page, at most the requested limit.",
  }),
  next_cursor: generatedNullable(
    z
      .string()
      .refine((value) => Array.from(value).length >= 1, "Enter a value")
      .refine((value) => Array.from(value).length <= 4096, "Use 4096 characters or fewer"),
  ).meta({
    minLength: 1,
    maxLength: 4096,
    description: "Opaque cursor for the next page, or null on the last page.",
  }),
}).meta({
  description: "One page of Library documents. To get the next page, pass `next_cursor` unchanged.",
});
/**
 * Preview of the start of a ready document's extracted text.
 */
export const libraryLibraryDocumentPreviewResponseSchema = generatedClosedObjectSchema({
  snippet: z.string().meta({
    description: "Start of the extracted text, or all of it when shorter.",
  }),
  truncated: z.boolean().meta({
    description: "True when the text continues past the snippet.",
  }),
}).meta({
  description: "Preview of the start of a ready document's extracted text.",
});
/**
 * Replaces all tags on a Library document.
 */
export const libraryLibraryDocumentTagsPatchRequestSchema = generatedClosedObjectSchema({
  tags: generatedRecordSchema(
    z.string(),
    z.union([z.string(), z.number().int(), generatedNumberSchema, z.boolean()]),
  ).meta({
    description:
      "Replacement tags. Values must be strings, integers, numbers, or booleans. The serialized object must not exceed 4 KiB.",
  }),
}).meta({
  description: "Replaces all tags on a Library document.",
});
/**
 * Instructions for uploading one byte range of a document file.
 */
export const libraryLibraryDocumentUploadPartSchema = generatedClosedObjectSchema({
  part_number: z.number().int().gte(1).lte(10000).meta({
    description: "1-indexed part number.",
  }),
  upload_url: generatedFormats["uri"].meta({
    format: "uri",
    description: "URL to which the caller uploads this part with an HTTP PUT request.",
  }),
  offset: z.number().int().gte(0).meta({
    description: "Byte offset in the source file where this part starts.",
  }),
  length: z.number().int().gte(1).meta({
    description: "Number of bytes to read from the source file for this part.",
  }),
}).meta({
  description: "Instructions for uploading one byte range of a document file.",
});
/**
 * Starts an upload for a document file. Complete the returned upload before you add the document to a Library.
 */
export const libraryLibraryDocumentUploadRequestSchema = generatedClosedObjectSchema({
  size_bytes: z.number().int().gte(1).meta({
    description: "Size of the file to upload, in bytes.",
  }),
}).meta({
  description:
    "Starts an upload for a document file. Complete the returned upload before you add the document to a Library.",
});
/**
 * Upload session and part instructions used to add a document to a Library.
 */
export const libraryLibraryDocumentUploadResponseSchema = generatedClosedObjectSchema({
  upload_id: generatedFormats["uuid"].meta({
    format: "uuid",
    description: "Upload session identifier to pass when adding the uploaded file to a Library.",
  }),
  parts: z.tuple([libraryLibraryDocumentUploadPartSchema], libraryLibraryDocumentUploadPartSchema).meta({
    description: "Upload URLs and byte ranges for each required upload part.",
  }),
  expires_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time after which the upload session can no longer be used to add a document.",
  }),
  parts_expires_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time after which the part upload URLs can no longer be used.",
  }),
}).meta({
  description: "Upload session and part instructions used to add a document to a Library.",
});
/**
 * Request to read one Library by its stable identifier.
 */
export const libraryLibraryGetRequestSchema = generatedClosedObjectSchema({
  library_id: libraryIdSchema.meta({
    description: "Stable identifier of the Library to read.",
  }),
}).meta({
  description: "Request to read one Library by its stable identifier.",
});
/**
 * Current Library metadata returned by create, list, read, and update operations.
 */
export const libraryLibraryWithRevisionSchema = generatedClosedObjectSchema({
  id: libraryIdSchema.meta({
    description: "Stable Library identifier. It does not change when the path changes.",
  }),
  path: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 300, "Use 300 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 300,
      description:
        "Current free-form folder path. Permissions name the path, and several Libraries can share one path and its permissions.",
    }),
  tags: generatedRecordSchema(
    z.string(),
    z.union([z.string(), z.number().int(), generatedNumberSchema, z.boolean()]),
  ).meta({
    description: "Current Library tags.",
  }),
  updated_by: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 200, "Use 200 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 200,
      description: "Identity that made the latest update.",
    }),
  updated_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time of the latest update.",
  }),
  created_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when the Library was created.",
  }),
  deleted_at: generatedNullable(generatedFormats["date-time"]).meta({
    format: "date-time",
    description: "Time when the Library was deleted, or null while it is active.",
  }),
}).meta({
  description: "Current Library metadata returned by create, list, read, and update operations.",
});
/**
 * Libraries that the caller can access.
 */
export const libraryLibraryListResponseSchema = generatedClosedObjectSchema({
  libraries: z.array(libraryLibraryWithRevisionSchema).meta({
    description: "Accessible Libraries ordered by creation time, newest first.",
  }),
}).meta({
  description: "Libraries that the caller can access.",
});
/**
 * Updates a Library path, tags, or both. Omitted fields keep their current values.
 */
export const libraryLibraryPatchRequestSchema = generatedClosedObjectSchema({
  path: generatedOptional(
    z
      .string()
      .refine((value) => Array.from(value).length >= 1, "Enter a value")
      .refine((value) => Array.from(value).length <= 300, "Use 300 characters or fewer")
      .refine((value) => value === "" || new RegExp("^[^{}*]*$", "u").test(value), "Use a valid format")
      .meta({
        minLength: 1,
        maxLength: 300,
        description:
          "New free-form folder path. It can contain slash-separated segments and does not require a prefix. It cannot contain {, } or *.",
      }),
  ),
  tags: generatedOptional(
    generatedRecordSchema(z.string(), z.union([z.string(), z.number().int(), generatedNumberSchema, z.boolean()])).meta(
      {
        description:
          "Replacement tags. Values must be strings, integers, numbers, or booleans. The serialized object must not exceed 4 KiB.",
      },
    ),
  ),
})
  .refine(
    (value) => Object.values(value).filter((item) => item !== undefined).length >= 1,
    "Change at least one field before saving",
  )
  .meta({
    description: "Updates a Library path, tags, or both. Omitted fields keep their current values.",
  });
/**
 * Access grant on a Library's current path. Every Library at that path shares it. Use `library:read` to read the Library, its revisions, its documents, and their previews. Use `library:write` to add documents, change metadata and tags, and restore trashed documents. Use `library:delete` to delete documents or the Library, and `library:admin` to manage its grants. `library:*` covers these operations, but not `library:upload`, which is scoped to the tenant.
 */
export const libraryLibraryPolicySchema = authzAuthzGrantInputSchema.meta({
  description:
    "Access grant on a Library's current path. Every Library at that path shares it. Use `library:read` to read the Library, its revisions, its documents, and their previews. Use `library:write` to add documents, change metadata and tags, and restore trashed documents. Use `library:delete` to delete documents or the Library, and `library:admin` to manage its grants. `library:*` covers these operations, but not `library:upload`, which is scoped to the tenant.",
});
/**
 * Recorded version of a Library's path and tags.
 */
export const libraryLibraryRevisionSchema = generatedClosedObjectSchema({
  library_id: libraryIdSchema.meta({
    description: "Identifier of the Library this revision belongs to.",
  }),
  path: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 300, "Use 300 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 300,
      description: "Free-form folder path recorded in this revision.",
    }),
  tags: generatedRecordSchema(
    z.string(),
    z.union([z.string(), z.number().int(), generatedNumberSchema, z.boolean()]),
  ).meta({
    description: "Tags recorded in this revision. Values are strings, integers, numbers, or booleans.",
  }),
  updated_by: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 200, "Use 200 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 200,
      description: "Identity that made this update.",
    }),
  updated_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when this revision was created.",
  }),
}).meta({
  description: "Recorded version of a Library's path and tags.",
});
export const libraryFormatsSchema = generatedClosedObjectSchema({
  extensions: z.array(z.string()).meta({
    description: "File extensions, each with its leading dot, the canonical one first.",
  }),
  mimes: z.array(z.string()).meta({
    description: "MIME types that map to this category.",
  }),
}).meta({
  title: "Formats",
});
/**
 * Supported document upload formats, grouped by category.
 */
export const libraryLibrarySupportedImportFormatsResponseSchema = generatedClosedObjectSchema({
  formats: generatedRecordSchema(z.string(), libraryFormatsSchema).meta({
    description: "Map from each format category to its file extensions and MIME types.",
  }),
}).meta({
  description: "Supported document upload formats, grouped by category.",
});
/**
 * Request to update one Library by its stable identifier.
 */
export const libraryLibraryUpdateRequestSchema = generatedClosedObjectSchema({
  library_id: libraryIdSchema.meta({
    description: "Stable identifier of the Library to update.",
  }),
  patch: libraryLibraryPatchRequestSchema,
}).meta({
  description: "Request to update one Library by its stable identifier.",
});
export default librarySchema;
