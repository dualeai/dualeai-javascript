// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { AuthzGrantInput } from "./authz.types.js";
import type { DocumentId } from "./document-id.types.js";
import type { GeneratedJsonValue } from "./runtime.js";
import type { LibraryId } from "./library-id.types.js";
import type { TraceId } from "./problem-details.types.js";
/**
 * Models for working with Libraries and their documents.
 */
export type Libraries = GeneratedJsonValue;
/**
 * Identity and current metadata of a Library. A Library is a collection of documents.
 */
export type Library = {
  id: LibraryId;
  current_path: string;
  current_tags: { [key: string]: string | number | number | boolean };
  created_at: string;
  deleted_at: string | null;
};
/**
 * Creates a Library at the requested path, or returns an active Library that already uses that path. The caller needs `library:write` on that path. Paths are not unique: Libraries at the same path share that path's permissions.
 */
export type LibraryCreateRequest = { path: string };
/**
 * Request to delete one Library by its stable identifier.
 */
export type LibraryDeleteRequest = { library_id: LibraryId };
/**
 * Receipt for one uploaded file part.
 */
export type LibraryDocumentCreatePartRef = { part_number: number; etag: string };
/**
 * Adds an uploaded file to a Library and queues it for ingestion.
 */
export type LibraryDocumentCreateRequest = {
  upload_id: string;
  filename: string;
  description?: string | null | undefined;
  tags?: { [key: string]: string | number | number | boolean } | undefined;
  content_sha256: string;
  size_bytes: number;
  parts: [LibraryDocumentCreatePartRef, ...LibraryDocumentCreatePartRef[]];
};
/**
 * Request to add one uploaded document to a Library.
 */
export type LibraryDocumentCreateOperationRequest = { library_id: LibraryId; document: LibraryDocumentCreateRequest };
/**
 * Receipt for a document accepted for asynchronous ingestion.
 */
export type LibraryDocumentCreateResponse = {
  document_id: DocumentId;
  library_id: LibraryId;
  status: "queued";
  location: string;
};
/**
 * Requests the deletion of one document by its Library and document identifiers.
 */
export type LibraryDocumentDeleteRequest = { library_id: LibraryId; document_id: DocumentId };
/**
 * Stable code for a document that could not be added. Each code's description says what happened and, when the fix is not obvious, what to change; a failed document's `detail` carries that text.
 */
export type LibraryErrorCode =
  | "EXPIRED_UPLOAD"
  | "DOCUMENT_UPLOAD_CANCELLED"
  | "HASH_MISMATCH"
  | "SIZE_MISMATCH"
  | "FORMAT_UNSUPPORTED"
  | "CORRUPT_DOCUMENT"
  | "DOCUMENT_TOO_LARGE"
  | "ENCRYPTED_DOCUMENT"
  | "EXTRACTION_FAILED"
  | "NO_READABLE_CONTENT"
  | "PROCESSING_TIMEOUT"
  | "DOCUMENT_PROCESSING_FAILED"
  | "MALWARE_DETECTED"
  | "LIBRARY_DELETED"
  | "LIBRARY_ACCESS_REVOKED";
/**
 * Problem details for a document that could not be added to its Library.
 */
export type LibraryDocumentFailure = {
  type?: string | undefined;
  title: string;
  status: number;
  detail: string;
  instance?: string | null | undefined;
  error_code: LibraryErrorCode;
  retryable: boolean;
  request_id: string | null;
  trace_id: TraceId | null;
  [key: string]: unknown;
};
/**
 * Requests one document by its Library and document identifiers.
 */
export type LibraryDocumentGetRequest = { library_id: LibraryId; document_id: DocumentId };
/**
 * Requests one page of documents from a Library.
 */
export type LibraryDocumentListRequest = { library_id: LibraryId; limit: number; cursor: string | null };
/**
 * Document ingestion status. When it is `failed`, `failure` says why.
 */
export type LibraryResponseDocumentStatus = "queued" | "processing" | "ready" | "failed";
/**
 * Document metadata returned by Library document operations. It reports ingestion in `status`, `progress_pct`, and `failure`. It returns neither the source nor the extracted content.
 */
export type PublicIndexedDocument = {
  document_id: DocumentId;
  library_id: LibraryId;
  filename: string;
  description: string | null;
  content_type: string | null;
  size_bytes: number;
  page_count: number | null;
  created_at: string;
  deleted_at: string | null;
  status: LibraryResponseDocumentStatus;
  progress_pct: number | null;
  failure: LibraryDocumentFailure | null;
  tags: { [key: string]: string | number | number | boolean };
};
/**
 * One page of Library documents. To get the next page, pass `next_cursor` unchanged.
 */
export type LibraryDocumentPage = { documents: PublicIndexedDocument[]; next_cursor: string | null };
/**
 * Preview of the start of a ready document's extracted text.
 */
export type LibraryDocumentPreviewResponse = { snippet: string; truncated: boolean };
/**
 * Replaces all tags on a Library document.
 */
export type LibraryDocumentTagsPatchRequest = { tags: { [key: string]: string | number | number | boolean } };
/**
 * Instructions for uploading one byte range of a document file.
 */
export type LibraryDocumentUploadPart = { part_number: number; upload_url: string; offset: number; length: number };
/**
 * Starts an upload for a document file. Complete the returned upload before you add the document to a Library.
 */
export type LibraryDocumentUploadRequest = { size_bytes: number };
/**
 * Upload session and part instructions used to add a document to a Library.
 */
export type LibraryDocumentUploadResponse = {
  upload_id: string;
  parts: [LibraryDocumentUploadPart, ...LibraryDocumentUploadPart[]];
  expires_at: string;
  parts_expires_at: string;
};
/**
 * Request to read one Library by its stable identifier.
 */
export type LibraryGetRequest = { library_id: LibraryId };
/**
 * Current Library metadata returned by create, list, read, and update operations.
 */
export type LibraryWithRevision = {
  id: LibraryId;
  path: string;
  tags: { [key: string]: string | number | number | boolean };
  updated_by: string;
  updated_at: string;
  created_at: string;
  deleted_at: string | null;
};
/**
 * Libraries that the caller can access.
 */
export type LibraryListResponse = { libraries: LibraryWithRevision[] };
/**
 * Updates a Library path, tags, or both. Omitted fields keep their current values.
 */
export type LibraryPatchRequest = {
  path?: string | undefined;
  tags?: { [key: string]: string | number | number | boolean } | undefined;
};
/**
 * Access grant on a Library's current path. Every Library at that path shares it. Use `library:read` to read the Library, its revisions, its documents, and their previews. Use `library:write` to add documents, change metadata and tags, and restore trashed documents. Use `library:delete` to delete documents or the Library, and `library:admin` to manage its grants. `library:*` covers these operations, but not `library:upload`, which is scoped to the tenant.
 */
export type LibraryPolicy = AuthzGrantInput;
/**
 * Recorded version of a Library's path and tags.
 */
export type LibraryRevision = {
  library_id: LibraryId;
  path: string;
  tags: { [key: string]: string | number | number | boolean };
  updated_by: string;
  updated_at: string;
};
export type Formats = { extensions: string[]; mimes: string[] };
/**
 * Supported document upload formats, grouped by category.
 */
export type LibrarySupportedImportFormatsResponse = { formats: { [key: string]: Formats } };
/**
 * Request to update one Library by its stable identifier.
 */
export type LibraryUpdateRequest = { library_id: LibraryId; patch: LibraryPatchRequest };
