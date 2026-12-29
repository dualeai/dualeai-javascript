import type { Context } from "./context.js";
import { libraryCall, poll, uploadFiles } from "./attachments.js";
import type { OutgoingRequest } from "./events/transport.js";
import type { LibraryWithRevision, PublicIndexedDocument } from "./models/library.types.js";
import {
  libraryLibraryDocumentPageSchema,
  libraryLibraryListResponseSchema,
  libraryLibraryWithRevisionSchema,
  libraryPublicIndexedDocumentSchema,
} from "./models/library.zod.js";
import { checkOptions, signalOf } from "./result-schema.js";
import type { LibrariesClient, Library, LibraryDocument } from "./types.js";
import { readWire } from "./wire.js";

/** The Libraries that the service account can access. Each method checks its options before it sends anything. */
export function librariesClient(context: Context): LibrariesClient {
  const send = <T>(
    method: OutgoingRequest["method"],
    path: readonly string[],
    body: OutgoingRequest["body"],
    read: ((value: unknown) => T) | null,
    signal: AbortSignal | undefined,
  ): Promise<T> => libraryCall(context, method, path, { body, read, taskId: null, signal });

  const getDocument = (libraryId: string, documentId: string, signal: AbortSignal | undefined) =>
    send("GET", [idOf(libraryId), "documents", idOf(documentId)], undefined, readDocument, signal);

  return {
    async create(library, options) {
      checkOptions("libraries.create()", library, ["path"]);
      return send("POST", [], { path: library.path }, readLibrary, signalOf("libraries.create()", options));
    },
    async list(options) {
      const read = (value: unknown): Library[] =>
        readWire(libraryLibraryListResponseSchema, value, "the Libraries").libraries.map(toLibrary);
      return send("GET", [], undefined, read, signalOf("libraries.list()", options));
    },
    async get(libraryId, options) {
      return send("GET", [idOf(libraryId)], undefined, readLibrary, signalOf("libraries.get()", options));
    },
    async update(libraryId, change, options) {
      checkOptions("libraries.update()", change, ["path", "tags"]);
      const { path, tags } = change;
      return send("PATCH", [idOf(libraryId)], { path, tags }, readLibrary, signalOf("libraries.update()", options));
    },
    async delete(libraryId, options) {
      return send("DELETE", [idOf(libraryId)], undefined, null, signalOf("libraries.delete()", options));
    },
    async upload(libraryId, files, options) {
      return uploadFiles(context, idOf(libraryId), files, signalOf("libraries.upload()", options));
    },
    async listDocuments(libraryId, options) {
      checkOptions("libraries.listDocuments()", options, ["signal", "limit", "cursor"]);
      const query = new URLSearchParams();
      if (options?.limit !== undefined) query.set("limit", String(options.limit));
      if (typeof options?.cursor === "string") query.set("cursor", options.cursor);
      const read = (value: unknown) => {
        const page = readWire(libraryLibraryDocumentPageSchema, value, "the documents of a Library");
        return { documents: page.documents.map(toDocument), nextCursor: page.next_cursor };
      };
      return send("GET", [idOf(libraryId), `documents?${query}`], undefined, read, options?.signal);
    },
    async getDocument(libraryId, documentId, options) {
      return getDocument(libraryId, documentId, signalOf("libraries.getDocument()", options));
    },
    async waitForDocument(libraryId, documentId, options) {
      const signal = signalOf("libraries.waitForDocument()", options);
      return poll(context, signal, async () => {
        const document = await getDocument(libraryId, documentId, signal);
        return document.status === "ready" || document.status === "failed" ? document : undefined;
      });
    },
    async deleteDocument(libraryId, documentId, options) {
      const path = [idOf(libraryId), "documents", idOf(documentId)];
      return send("DELETE", path, undefined, null, signalOf("libraries.deleteDocument()", options));
    },
  };
}

/** An ID is one step of an address. Another text, such as "..", would name something else there. */
function idOf(id: unknown): string {
  if (typeof id === "string" && /^[\w-]+$/.test(id)) return id;
  throw new TypeError("This is not the ID of a Library or of a document, as create(), list() and upload() give them.");
}

function readLibrary(value: unknown): Library {
  return toLibrary(readWire(libraryLibraryWithRevisionSchema, value, "a Library"));
}

function readDocument(value: unknown): LibraryDocument {
  return toDocument(readWire(libraryPublicIndexedDocumentSchema, value, "a document"));
}

function toLibrary(library: LibraryWithRevision): Library {
  return {
    id: library.id,
    path: library.path,
    tags: library.tags,
    updatedBy: library.updated_by,
    updatedAt: new Date(library.updated_at),
    createdAt: new Date(library.created_at),
  };
}

function toDocument(document: PublicIndexedDocument): LibraryDocument {
  const { failure } = document;
  return {
    documentId: document.document_id,
    libraryId: document.library_id,
    filename: document.filename,
    description: document.description,
    contentType: document.content_type,
    sizeBytes: document.size_bytes,
    pageCount: document.page_count,
    status: document.status,
    progressPct: document.progress_pct,
    failure: failure && {
      code: failure.error_code,
      title: failure.title,
      detail: failure.detail,
      retryable: failure.retryable,
      traceId: failure.trace_id,
    },
    tags: document.tags,
    createdAt: new Date(document.created_at),
  };
}
