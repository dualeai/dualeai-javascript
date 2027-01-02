import type { Context } from "./context.js";
import { BusinessError, DualeAIAuthError, DualeAIError, LibraryUploadError } from "./exceptions.js";
import { answerError, attempt, call, eitherSignal, wait } from "./events/client.js";
import type { CallSettings } from "./events/client.js";
import type { OutgoingRequest } from "./events/transport.js";
import type { Attachment } from "./models/attachment.types.js";
import { attachmentSchema } from "./models/attachment.zod.js";
import type {
  LibraryDocumentCreatePartRef,
  LibraryDocumentPage,
  LibraryDocumentUploadPart,
  PublicIndexedDocument,
} from "./models/library.types.js";
import {
  libraryLibraryDocumentCreateRequestSchema,
  libraryLibraryDocumentCreateResponseSchema,
  libraryLibraryDocumentPageSchema,
  libraryLibraryDocumentUploadResponseSchema,
  libraryLibraryWithRevisionSchema,
} from "./models/library.zod.js";
import { checkOptions } from "./result-schema.js";
import { nodeCrypto, nodeFs } from "./runtime.js";
import type { FileInput, FilePath, LibraryDocumentReceipt } from "./types.js";
import { isObject, readWire, toHex } from "./wire.js";

/** How many parts of the files of one call are sent at once: Workers open no more connections. */
const PARTS_AT_ONCE = 6;
/**
 * How many files of one call are sent at once: a small one spends its time waiting for three answers, one after the other.
 * Twice as many could be more requests than Duale AI takes from one address.
 */
const FILES_AT_ONCE = 12;

// The tag that `ask()` puts on a document: the SHA-256 of its bytes. The same request, sent again, finds it.
const HASH_TAG = "sha256";

// The mark of what `fromPath()` gives. JSON has no symbols, so nothing that a visitor sends can carry it. `Symbol.for`
// lets two copies of this package read the files of each other.
const DISK = Symbol.for("dualeai.fromPath");

/**
 * A file of this computer, read while it is sent: a wrong path throws a `LibraryUploadError` then, not here. The Agent
 * reads its name and `description`, never its folder. No other form of a file reads the disk: never give this one a path
 * that a visitor chose.
 */
export function fromPath(path: string, description?: string): FilePath {
  if (typeof path !== "string" || path === "") throw new TypeError("fromPath() takes the path of a file, as a string.");
  checkDescription(description, "fromPath()");
  // The public type says nothing of what the mark holds, so that nobody writes one by hand.
  return Object.freeze({ [DISK]: Object.freeze({ path, description }) }) as unknown as FilePath;
}

/** One file, opened and hashed. */
interface OpenFile {
  readonly filename: string;
  readonly description: string | undefined;
  /** Read piece by piece when it comes from the disk. */
  readonly data: Blob;
  /** Its SHA-256. */
  readonly hash: string;
}

/** Where the files of one call go. */
interface Destination {
  readonly context: Context;
  readonly libraryId: string;
  /** Null for files that belong to no Task. */
  readonly taskId: string | null;
  readonly signal: AbortSignal | undefined;
}

/**
 * Sends the files of a Task to the Library of that Task, waits until Duale AI has read them all, and gives what the
 * request says of them. A file that this Library already holds is not sent again. `isNew`: nobody used this Task ID before,
 * so its Library holds nothing.
 */
export async function attachFiles(
  context: Context,
  { taskId, isNew }: { readonly taskId: string; readonly isNew: boolean },
  files: readonly FileInput[],
  signal: AbortSignal | undefined,
): Promise<Attachment[]> {
  const opened = await openFiles(files, taskId, signal);
  if (opened.length === 0) return [];
  const { id: libraryId } = await call(
    context,
    "libraries",
    ({ tenantId, agentId }) => ({
      method: "POST",
      path: libraryPath(tenantId, []),
      body: { path: `agent/${agentId}/task/${taskId}` },
    }),
    { read: (value) => readWire(libraryLibraryWithRevisionSchema, value, "a Library"), taskId, signal },
  );
  const to: Destination = { context, libraryId, taskId, signal };
  const receipts = await sendEach(opened, isNew ? [] : await documentsOf(to), to);

  await poll(context, signal, async () => {
    const documents = new Map((await documentsOf(to)).map((document) => [document.document_id, document]));
    for (const receipt of receipts) {
      const document = documents.get(receipt.documentId);
      const failure =
        document === undefined
          ? new DualeAIError("the document was deleted before Duale AI had read it.", { retryable: true })
          : // Its `detail` says why Duale AI cannot read the file, and what to change.
            document.failure &&
            new DualeAIError(document.failure.detail, answerError(document.failure.status, document.failure));
      if (failure === null) continue;
      const others = receipts.filter((other) => other !== receipt);
      throw uploadError(failure, receipt.filename, others, taskId);
    }
    return receipts.every(({ documentId }) => documents.get(documentId)?.status === "ready") || undefined;
  });
  return receipts.map(({ documentId, filename }, index) => ({
    // A Task that continues another keeps one attachment for each key, so no two Tasks may use the same key.
    key: documentId,
    filename,
    description: opened[index]?.description ?? "",
  }));
}

/** Sends the files to a Library and gives a receipt for each, in the same order. */
export async function uploadFiles(
  context: Context,
  libraryId: string,
  files: readonly FileInput[],
  signal: AbortSignal | undefined,
): Promise<readonly LibraryDocumentReceipt[]> {
  return sendEach(await openFiles(files, null, signal), [], { context, libraryId, taskId: null, signal });
}

/** One request about the Libraries of the organization. A second one changes nothing, so a lost one is sent again. */
export function libraryCall<T>(
  context: Context,
  method: OutgoingRequest["method"],
  path: readonly string[],
  { body, ...settings }: CallSettings<T> & Pick<OutgoingRequest, "body">,
): Promise<T> {
  return call(context, "libraries", ({ tenantId }) => ({ method, path: libraryPath(tenantId, path), body }), settings);
}
function libraryPath(tenantId: string, path: readonly string[]): string {
  return ["/v1/hpke/tenants", tenantId, ...path].join("/");
}

/**
 * Reads until `read` gives an answer: often at first, because Duale AI reads a small file in seconds. The waits grow
 * slowly: an answer is seen soon after it is there, for few more reads.
 */
export async function poll<T>(
  context: Context,
  signal: AbortSignal | undefined,
  read: () => Promise<T | undefined>,
): Promise<T> {
  const until = eitherSignal(context.closed, signal);
  const longest = context.timing.documentPollMs;
  for (let pause = longest / 8; ; pause = Math.min(pause * 1.2, longest)) {
    const answer = await read();
    if (answer !== undefined) return answer;
    await wait(pause, until);
  }
}

/** Every document of the Library, in the largest pages that Duale AI gives. */
async function documentsOf({ context, libraryId, taskId, signal }: Destination): Promise<PublicIndexedDocument[]> {
  const documents: PublicIndexedDocument[] = [];
  let cursor = "";
  for (;;) {
    const page: LibraryDocumentPage = await libraryCall(context, "GET", [libraryId, `documents?limit=500${cursor}`], {
      read: (value) => readWire(libraryLibraryDocumentPageSchema, value, "the documents of a Library"),
      taskId,
      signal,
    });
    documents.push(...page.documents);
    if (page.next_cursor === null) return documents;
    cursor = `&cursor=${encodeURIComponent(page.next_cursor)}`;
  }
}

/** Opens every file before the first request, so that a wrong one sends nothing. */
async function openFiles(
  files: readonly FileInput[],
  taskId: string | null,
  signal: AbortSignal | undefined,
): Promise<OpenFile[]> {
  if (!Array.isArray(files)) throw new TypeError('"files" takes a list, such as [fromPath("report.pdf")].');
  const opened: OpenFile[] = [];
  // One after the other: a page holds the whole file in memory to hash it.
  for (const { source, ...file } of files.map(nameFile)) {
    try {
      const data = typeof source === "string" ? await openPath(source) : source;
      if (data.size === 0) throw new DualeAIError("the file is empty.", {});
      opened.push({ ...file, data, hash: await hashOf(data, signal) });
    } catch (error) {
      signal?.throwIfAborted();
      throw uploadError(error instanceof DualeAIError ? error : diskError(error), file.filename, [], taskId);
    }
  }
  return opened;
}

/** Says what each input is, or how to write it. `source` is a path of the disk, or the data. */
function nameFile(
  input: unknown,
  index: number,
): Pick<OpenFile, "filename" | "description"> & { source: string | Blob } {
  const where = `files[${index}]`;
  if (!isObject(input))
    throw new TypeError(`${where} is not a file: give fromPath("…"), a File or { data, filename }.`);
  if (DISK in input) {
    // Only `fromPath()` writes this mark, in this copy of the package or in another one.
    const { path, description } = input[DISK] as { path: string; description: string | undefined };
    return { filename: nameOf(path, where), description, source: path };
  }
  if (input instanceof File) return { filename: nameOf(input.name, where), description: undefined, source: input };
  if (input instanceof Blob) throw new TypeError(`${where} has no name: give { data, filename }.`);
  if ("path" in input) throw new TypeError(`${where} has a path: only fromPath("…") reads the disk.`);
  checkOptions(where, input, ["data", "filename", "description"]);
  const { data, filename, description } = input as { data?: unknown; filename?: unknown; description?: unknown };
  if (!(data instanceof Blob || ArrayBuffer.isView(data))) {
    throw new TypeError(`${where}.data is not a Blob or a Uint8Array.`);
  }
  checkDescription(description, where);
  // A `Blob` copies the bytes: a later change to them does nothing here.
  const source = data instanceof Blob ? data : new Blob([data as ArrayBufferView<ArrayBuffer>]);
  return { filename: nameOf(filename, where), description, source };
}

/** The last part of a path, whichever computer wrote it: a folder is never sent. */
function nameOf(path: unknown, where: string): string {
  const name = typeof path === "string" ? path.split(/[\\/]/).findLast((part) => part !== "") : undefined;
  if (name === undefined) throw new TypeError(`${where} has no filename.`);
  const { error } = libraryLibraryDocumentCreateRequestSchema.shape.filename.safeParse(name);
  if (error !== undefined)
    throw new TypeError(`The filename of ${where} is refused: ${error.issues[0]?.message ?? ""}`);
  return name;
}

/** Asks the disk first: a folder opens like a file and, on Bun, a path that does not exist opens as an empty one. */
async function openPath(path: string): Promise<Blob> {
  if (nodeFs === undefined) {
    throw new DualeAIError("fromPath() finds no disk here. Give a File, or { data, filename }.", {});
  }
  if ((await nodeFs.promises.stat(path)).isFile()) return nodeFs.openAsBlob(path);
  throw new DualeAIError("fromPath() takes a file, not a folder or a device.", {});
}

/** The SHA-256 of the data, read piece by piece where there is a way to: a page hashes only what it holds whole. */
async function hashOf(data: Blob, signal: AbortSignal | undefined): Promise<string> {
  if (nodeCrypto === undefined) return toHex(await crypto.subtle.digest("SHA-256", await data.arrayBuffer()));
  const hash = nodeCrypto.createHash("sha256");
  for await (const piece of data.stream()) {
    signal?.throwIfAborted();
    hash.update(piece);
  }
  return hash.digest("hex");
}

/** The error of the disk quotes the whole path, so only its code is kept. */
function diskError(error: unknown): DualeAIError {
  const code = isObject(error) && "code" in error && typeof error.code === "string" ? ` (${error.code})` : "";
  return new DualeAIError(
    `the file cannot be read${code}. Check its path, its permissions, and that nothing writes to it.`,
    {},
  );
}

/** Sends each file that is not among the `held` documents. After a failure, no other file starts. */
async function sendEach(
  files: readonly OpenFile[],
  held: readonly PublicIndexedDocument[],
  to: Destination,
): Promise<readonly LibraryDocumentReceipt[]> {
  const [turns, partTurns] = [new Turns(FILES_AT_ONCE), new Turns(PARTS_AT_ONCE)];
  const receipts = files.map((): LibraryDocumentReceipt | undefined => undefined);
  const failures: { readonly error: unknown; readonly filename: string }[] = [];
  const work = files.map((file, index) =>
    turns.run(async () => {
      if (failures.length > 0) return;
      const { filename } = file;
      try {
        const document = held.find((one) => holds(one, file));
        const documentId = document?.document_id ?? (await sendFile(file, to, partTurns));
        receipts[index] = { documentId, libraryId: to.libraryId, filename };
      } catch (error) {
        failures.push({ error, filename });
      }
    }),
  );
  await Promise.all(work);
  const arrived = receipts.filter((receipt) => receipt !== undefined);
  const [first] = failures;
  if (first === undefined) return arrived;
  // A refused token or permission says nothing about one file: it stays the error that it is.
  if (!(first.error instanceof DualeAIError) || first.error instanceof DualeAIAuthError) throw first.error;
  throw uploadError(first.error, first.filename, arrived, to.taskId);
}

/** Whether a document of a Task holds this file. One that failed for good does: the same bytes would fail again. */
function holds({ filename, tags, failure }: PublicIndexedDocument, file: OpenFile): boolean {
  return filename === file.filename && tags[HASH_TAG] === file.hash && failure?.retryable !== true;
}

/** Sends one file, then adds it to the Library. Gives the ID of the document. */
async function sendFile(file: OpenFile, to: Destination, turns: Turns): Promise<string> {
  const { context, libraryId, taskId, signal } = to;
  const { filename, description, data, hash } = file;
  const upload = await libraryCall(context, "POST", ["document-uploads"], {
    body: { size_bytes: data.size },
    read: (value) => readWire(libraryLibraryDocumentUploadResponseSchema, value, "where to send a file"),
    taskId,
    signal,
  });
  // The first part that fails ends the others.
  const stop = new AbortController();
  const until = { taskId, signal: eitherSignal(stop.signal, signal) };
  const sending = upload.parts.map((part) => turns.run(() => sendPart(context, data, part, until)));
  const parts = await Promise.all(sending).finally(() => {
    stop.abort();
  });
  try {
    const body = {
      upload_id: upload.upload_id,
      filename,
      description,
      tags: taskId === null ? undefined : { [HASH_TAG]: hash },
      content_sha256: hash,
      size_bytes: data.size,
      parts,
    };
    const document = await libraryCall(context, "POST", [libraryId, "documents"], {
      body,
      read: (value) => readWire(libraryLibraryDocumentCreateResponseSchema, value, "the receipt of a file"),
      taskId,
      signal,
    });
    return document.document_id;
  } catch (error) {
    // When the answer was lost and Duale AI has read the file since, it refuses the second request: the file is there.
    // Only the tag of a Task's file tells which document it is.
    if (taskId === null || !(error instanceof BusinessError) || error.problemDetails?.status !== 409) throw error;
    const document = (await documentsOf(to)).find((one) => holds(one, file));
    if (document === undefined) throw error;
    return document.document_id;
  }
}

/** The words of the storage for a part that did not arrive whole, under the status of a wrong request. */
const CUT = /<Code>(?:RequestTimeout|IncompleteBody|ClientDisconnect)/;

/** Sends one part to the file storage, again when it is lost: a part that arrives twice is stored once. */
function sendPart(
  context: Context,
  data: Blob,
  { part_number, upload_url, offset, length }: LibraryDocumentUploadPart,
  until: { readonly taskId: string | null; readonly signal: AbortSignal },
): Promise<LibraryDocumentCreatePartRef> {
  const bytes = data.slice(offset, offset + length);
  return attempt(context, until, async ({ signal }) => {
    const answer = await context.transport.put(upload_url, bytes, signal);
    const { ok, status } = answer;
    let said = "";
    if (status === 400) said = await answer.text().catch(() => "");
    else await answer.body?.cancel();
    if (!ok) {
      const code = status === 429 ? "RATE_LIMIT_EXCEEDED" : null;
      const retryable = status === 408 || status === 429 || status >= 500 || CUT.test(said);
      throw new DualeAIError(`the file storage answered HTTP ${status}.`, { code, retryable });
    }
    const etag = answer.headers.get("etag");
    if (etag !== null) return { part_number, etag };
    // In a page, the browser hides the header unless the storage exposes it (its CORS rule).
    throw new DualeAIError("the file storage hides the header ETag. In a page, its CORS rule must expose it.", {});
  });
}

/** Lets some works run at once. The others wait for their turn. */
class Turns {
  #free: number;
  readonly #waiting: (() => void)[] = [];

  constructor(atOnce: number) {
    this.#free = atOnce;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.#free > 0) this.#free -= 1;
    else await new Promise<void>((resolve) => this.#waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = this.#waiting.shift();
      if (next === undefined) this.#free += 1;
      else next();
    }
  }
}

/** The public error of one file: what went wrong, after its name. */
function uploadError(
  cause: DualeAIError,
  filename: string,
  arrived: readonly LibraryDocumentReceipt[],
  taskId: string | null,
): LibraryUploadError {
  const { code, retryable, traceId, problemDetails } = cause;
  const message = `${JSON.stringify(filename)}: ${cause.message}`;
  return new LibraryUploadError(message, filename, arrived, {
    code,
    retryable,
    taskId,
    traceId,
    problemDetails,
    cause,
  });
}

function checkDescription(description: unknown, where: string): asserts description is string | undefined {
  const { error } = attachmentSchema.shape.description.optional().safeParse(description);
  if (error === undefined) return;
  throw new TypeError(`The description given to ${where} is refused: ${error.issues[0]?.message ?? ""}`);
}
