import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { BusinessError, DualeAIAuthError, fromPath, LibraryUploadError } from "dualeai";
import type { DualeAISDK, FileInput } from "dualeai";
import type { Attachment } from "../dist/models/attachment.types.js";
import { nowhere, SHIPPED_ROOT_MODULE, startPlatform, TASKS } from "./support/platform.ts";
import type { Answer, Platform, Received } from "./support/platform.ts";
import { problem, quickSdk } from "./support/shared.ts";

const LIBRARY = "0193b1f0-0000-7000-8000-000000000001";
const TASK = "contract-review-1";
const PART_BYTES = 1_000;
const ATTEMPTS = 3;
/** Short waits, and a number of attempts of its own. */
const WAITS = { attempts: ATTEMPTS, firstWaitMs: 2, lastWaitMs: 4, crowdedWaitMs: 50, documentPollMs: 8 };
const SECRET = "X-Amz-Signature=0f0f0f";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A document as Duale AI lists it. */
interface Document {
  readonly document_id: string;
  readonly library_id: string;
  readonly filename: string;
  readonly description: string | null;
  readonly size_bytes: number;
  readonly tags: Record<string, unknown>;
  status: "queued" | "processing" | "ready" | "failed";
  failure: object | null;
}
interface NewDocument {
  upload_id: string;
  filename: string;
  description?: string;
  tags?: Record<string, unknown>;
  content_sha256: string;
  size_bytes: number;
  parts: { part_number: number; etag: string }[];
}

/** The Libraries of the platform: it cuts each file in parts, puts it together again, then reads it. */
class Libraries {
  readonly documents: Document[] = [];
  /** The bytes of each document. */
  readonly bytes = new Map<string, Buffer>();
  readonly paths: string[] = [];
  /** Changes a document each time that somebody lists it. By default, one that was seen once is ready. */
  read: (document: Document) => void = (document) => {
    if (document.status !== "failed") document.status = document.status === "queued" ? "processing" : "ready";
  };
  /** Answers in the place of the creation of a document. */
  create: ((request: NewDocument) => Answer | undefined) | undefined;
  /** The most documents of a page. By default one, so that a reader of the first page alone is wrong. */
  pageSize = 1;
  uploadUrl = "https://storage.test";
  readonly #platform: Platform;
  readonly #uploads = new Map<string, number>();

  constructor(platform: Platform) {
    this.#platform = platform;
    const root = "/v1/hpke/tenants/acme";
    platform.on("libraries", "POST", root, ({ body }) => {
      const { path } = body as { path: string };
      this.paths.push(path);
      const time = "2026-12-27T20:00:00.123456Z";
      const by = { updated_by: "service_account:stock-desk", updated_at: time, created_at: time, deleted_at: null };
      return { status: 201, json: { id: LIBRARY, path, tags: {}, ...by } };
    });
    platform.on("libraries", "POST", `${root}/document-uploads`, (request) => this.#open(request));
    platform.on("libraries", "POST", `${root}/${LIBRARY}/documents`, (request) => this.#add(request));
    platform.on("libraries", "GET", new RegExp(`^${root}/${LIBRARY}/documents(\\?|$)`), (request) =>
      this.#list(request),
    );
  }

  /** Each part of a file that reached the storage, by its address without the signature. */
  parts(): Map<string, Uint8Array> {
    const puts = this.#platform.outer.filter(({ method }) => method === "PUT");
    return new Map(puts.map(({ url, body }) => [url.split("?")[0] ?? "", body]));
  }

  #open({ body }: Received): Answer {
    const { size_bytes: size } = body as { size_bytes: number };
    const id = randomUUID();
    this.#uploads.set(id, size);
    const parts = Array.from({ length: Math.ceil(size / PART_BYTES) }, (_, index) => ({
      part_number: index + 1,
      upload_url: `${this.uploadUrl}/${id}/${index + 1}?${SECRET}`,
      offset: index * PART_BYTES,
      length: Math.min(PART_BYTES, size - index * PART_BYTES),
    }));
    const later = "2026-12-28T20:00:00Z";
    return { status: 201, json: { upload_id: id, parts, expires_at: later, parts_expires_at: later } };
  }

  #add({ body }: Received): Answer {
    const request = body as NewDocument;
    const replaced = this.create?.(request);
    if (replaced !== undefined) return replaced;
    return { status: 202, json: this.add(request) };
  }

  /** Refuses the parts that are not in order, as Duale AI does, and the tags that are not those of the storage. */
  add(request: NewDocument): object {
    const parts = this.parts();
    const pieces = request.parts.map(({ part_number, etag }, index) => {
      const piece = parts.get(`${this.uploadUrl}/${request.upload_id}/${part_number}`);
      assert.ok(piece, `part ${part_number} never arrived`);
      assert.equal(part_number, index + 1);
      assert.equal(etag, `"${createHash("md5").update(piece).digest("hex")}"`);
      return piece;
    });
    const bytes = Buffer.concat(pieces);
    assert.equal(bytes.length, this.#uploads.get(request.upload_id));
    assert.equal(request.size_bytes, bytes.length);
    assert.equal(request.content_sha256, sha256(bytes));
    const document: Document = {
      document_id: randomUUID(),
      library_id: LIBRARY,
      filename: request.filename,
      description: request.description ?? null,
      size_bytes: request.size_bytes,
      tags: request.tags ?? {},
      status: "queued",
      failure: null,
    };
    this.documents.push(document);
    this.bytes.set(document.document_id, bytes);
    const { document_id, library_id } = document;
    return { document_id, library_id, status: "queued", location: `documents/${document_id}` };
  }

  #list({ path }: Received): Answer {
    const query = new URL(path, "https://platform.test").searchParams;
    const cursor = query.get("cursor") ?? "&+0";
    assert.match(cursor, /^&\+\d+$/, "the cursor came back changed");
    const index = Number(cursor.slice(2));
    // A hundred when nobody asks for more, as Duale AI does.
    const end = index + Math.min(this.pageSize, Number(query.get("limit") ?? 100));
    const page = this.documents.slice(index, end);
    page.forEach(this.read);
    const documents = page.map((document) => ({
      ...document,
      content_type: null,
      page_count: null,
      created_at: "2026-12-27T20:00:01Z",
      deleted_at: null,
      progress_pct: null,
    }));
    return {
      status: 200,
      json: { documents, next_cursor: end < this.documents.length ? `&+${end}` : null },
    };
  }

  /** The document `filename` cannot be read. */
  refuse(filename: string, error_code: string, detail: string, retryable: boolean): void {
    this.read = (document) => {
      document.status = document.filename === filename ? "failed" : "ready";
      if (document.status !== "failed") return;
      const ids = { request_id: null, trace_id: "0af7651916cd43dd8448eb211c80319c" };
      document.failure = { title: "Not read", status: 422, detail, error_code, retryable, ...ids };
    };
  }
}

interface World {
  readonly platform: Platform;
  readonly libraries: Libraries;
  readonly sdk: DualeAISDK;
  /** Sends the files with a Task, and gives what the Task names. */
  readonly attach: (files: readonly FileInput[], signal?: AbortSignal, by?: DualeAISDK) => Promise<Attachment[]>;
  /** A new folder of the disk. */
  readonly folder: string;
  /** Writes a file in it, and gives its path. */
  readonly write: (name: string, bytes: Uint8Array | string) => string;
  /** The requests that open an upload, and the parts that left. */
  readonly sent: () => { uploads: number; parts: number };
}

async function inWorld(run: (world: World) => Promise<void>): Promise<void> {
  const platform = await startPlatform();
  const folder = mkdtempSync(join(tmpdir(), "dualeai-secret-folder-"));
  platform.on("http-bridge", "POST", TASKS, () => ({ status: 202 }));
  const sdk = quickSdk(platform, WAITS);
  try {
    await run({
      platform,
      libraries: new Libraries(platform),
      sdk,
      async attach(files, signal, by = sdk) {
        await by.ask("Read them.", { taskId: TASK, files, signal });
        return (platform.received.at(-1)?.body as { attachments: Attachment[] }).attachments;
      },
      folder,
      write(name, bytes) {
        const path = join(folder, name);
        writeFileSync(path, bytes);
        return path;
      },
      sent: () => ({
        uploads: platform.received.filter(({ path }) => path.endsWith("/document-uploads")).length,
        parts: platform.outer.filter(({ method }) => method === "PUT").length,
      }),
    });
  } finally {
    await sdk.close();
    rmSync(folder, { recursive: true, force: true });
    await platform.stop();
  }
}

/** The error of `work`, which must be a `LibraryUploadError`. */
async function uploadErrorOf(work: Promise<unknown>): Promise<LibraryUploadError> {
  const error: unknown = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  assert.ok(error instanceof LibraryUploadError, `expected a LibraryUploadError, got ${inspect(error)}`);
  return error;
}

// The disk

test("a file of the disk arrives whole, with its name and without its folder", () =>
  inWorld(async ({ attach, libraries, platform, folder, write }) => {
    const bytes = randomBytes(2 * PART_BYTES + 500);
    const path = write("2025.pdf", bytes);
    const attachments = await attach([fromPath(path, "Contract in force")]);

    assert.deepEqual(libraries.paths, [`agent/stock-desk/task/${TASK}`]);
    const [document] = libraries.documents;
    assert.ok(document);
    assert.deepEqual(libraries.bytes.get(document.document_id), bytes);
    assert.equal(document.filename, "2025.pdf");
    assert.equal(document.description, "Contract in force");
    assert.deepEqual(attachments, [
      { key: document.document_id, filename: "2025.pdf", description: "Contract in force" },
    ]);
    const said = JSON.stringify([platform.received, platform.outer.map(({ url, headers }) => ({ url, headers }))]);
    assert.ok(!said.includes(folder), "the folder was sent");
  }));

test("a wrong path sends nothing, and the error names the file alone", () =>
  inWorld(async ({ attach, platform, folder, write }) => {
    const good = fromPath(write("good.txt", "good"));
    mkdirSync(join(folder, "reports"));
    const wrong: [path: string, filename: string, message: RegExp][] = [
      [join(folder, "none.pdf"), "none.pdf", /^"none\.pdf": the file cannot be read \(ENOENT\)\. Check its path/],
      [join(folder, "reports"), "reports", /not a folder/],
      [`${join(folder, "reports")}/`, "reports", /not a folder/],
      ["/dev/null", "null", /device/],
      [write("none.txt", ""), "none.txt", /the file is empty/],
    ];
    for (const [path, filename, message] of wrong) {
      const error = await uploadErrorOf(attach([good, fromPath(path)]));
      assert.equal(error.filename, filename);
      assert.match(error.message, message);
      assert.equal(error.taskId, TASK);
      assert.equal(error.retryable, false);
      assert.deepEqual(error.completedReceipts, []);
      assert.ok(!inspect(error, { depth: 9 }).split("\n    at ")[0]?.includes(folder), "the error names the folder");
    }
    assert.deepEqual(platform.outer, []);
  }));

test("a file that goes while it is sent is an error of the file, not of the storage", () =>
  inWorld(async ({ sdk, platform, folder, write, sent }) => {
    const path = write("2025.pdf", randomBytes(PART_BYTES));
    platform.intercept(({ url }) => {
      // Its hash is known by now, and its first part leaves next.
      if (url.includes("/libraries/")) rmSync(path, { force: true });
      return undefined;
    });
    const error = await uploadErrorOf(sdk.libraries.upload(LIBRARY, [fromPath(path)]));
    assert.equal(error.message, '"2025.pdf": the file changed, or is gone.');
    assert.equal(error.retryable, false);
    assert.ok(!inspect(error, { depth: 9 }).split("\n    at ")[0]?.includes(folder), "the error names the folder");
    assert.equal(sent().parts, 0);
  }));

// What a developer gives

test("nothing that a visitor can send reads the disk", () =>
  inWorld(async ({ attach, platform, write }) => {
    const path = write("private.txt", "private");
    const made = fromPath(path, "Private");
    const sentByVisitor: unknown[] = [
      { path },
      { path, description: "Private" },
      { path, filename: "a.txt", data: "text" },
      path,
      JSON.parse(JSON.stringify(made)),
      structuredClone(made),
      null,
      [],
      { data: "text", filename: "a.txt" },
      { data: { path }, filename: "a.txt" },
    ];
    for (const input of sentByVisitor) {
      await assert.rejects(attach([input as FileInput]), TypeError, inspect(input));
    }
    assert.deepEqual(platform.outer, []);
  }));

test("a wrong file is a TypeError that says what to write", async () => {
  await inWorld(async ({ attach }) => {
    const wrong: [input: unknown, message: RegExp][] = [
      ["2025.pdf", /^files\[1\] is not a file: give fromPath\("…"\)/],
      [{ path: "2025.pdf" }, /only fromPath\("…"\) reads the disk/],
      [new Blob(["a"]), /has no name: give \{ data, filename \}/],
      [{ data: new Blob(["a"]) }, /no filename/],
      [{ data: new Blob(["a"]), filename: "x".repeat(501) }, /filename.*500 characters/],
      [{ data: "a", filename: "a.txt" }, /files\[1\]\.data is not a Blob or a Uint8Array/],
      [{ data: new Blob(["a"]), filename: "a.txt", name: "b" }, /name/],
      [{ data: new Blob(["a"]), filename: "a.txt", description: 3 }, /description/],
      [{ data: new Blob(["a"]), filename: "a.txt", description: "x".repeat(501) }, /description.*500 characters/],
    ];
    const good = { data: new Blob(["a"]), filename: "a.txt" };
    for (const [input, message] of wrong) {
      await assert.rejects(attach([good, input as FileInput]), {
        name: "TypeError",
        message,
      });
    }
    await assert.rejects(attach(good as unknown as FileInput[]), /takes a list/);
  });
  assert.throws(() => fromPath(""), TypeError);
  assert.throws(() => fromPath(new URL("file:///a.txt") as unknown as string), TypeError);
  for (const description of [3 as unknown as string, "x".repeat(501)]) {
    assert.throws(() => fromPath("a.txt", description), TypeError);
  }
});

test("an empty list of files creates no Library", () =>
  inWorld(async ({ attach, platform }) => {
    assert.deepEqual(await attach([]), []);
    assert.deepEqual(
      platform.received.map(({ path }) => path),
      [TASKS],
    );
  }));

test("data in memory arrives whole, under the last part of its name", () =>
  inWorld(async ({ attach, libraries }) => {
    const bytes = new Uint8Array(randomBytes(PART_BYTES + 1));
    const files: FileInput[] = [
      { data: bytes, filename: "scan.pdf", description: "A scan" },
      { data: new Blob([bytes]), filename: "/home/me/private/scan-2.pdf" },
      new File([bytes], "C:\\Users\\me\\scan-3.pdf"),
    ];
    const attachments = await attach(files);
    assert.deepEqual(
      attachments.map(({ filename, description }) => [filename, description]),
      [
        ["scan.pdf", "A scan"],
        ["scan-2.pdf", ""],
        ["scan-3.pdf", ""],
      ],
    );
    for (const { key } of attachments) assert.deepEqual(libraries.bytes.get(key), Buffer.from(bytes));
  }));

// The parts

test("a part that is lost, refused for a moment or slowed down is sent again", () =>
  inWorld(async ({ sdk, libraries, platform }) => {
    // The words of S3 and of Cloudflare R2 for a part that did not arrive whole.
    const cut = ["RequestTimeout", "IncompleteBody", "ClientDisconnect"].map((code) => ({
      status: 400,
      body: `<?xml version="1.0"?><Error><Code>${code}</Code></Error>`,
    }));
    const answers = [500, 503, 429, 408].map((status) => ({ status, body: "<Error/>" }));
    for (const fault of [{ cut: true } as const, ...answers, ...cut]) {
      let tries = 0;
      platform.intercept(({ method }) => {
        if (method !== "PUT") return undefined;
        tries += 1;
        if (tries > 1) return undefined;
        return fault;
      });
      const start = performance.now();
      const file = { data: new Blob(["the whole part"]), filename: "a.txt" };
      const [receipt] = await sdk.libraries.upload(LIBRARY, [file]);
      assert.equal(String(libraries.bytes.get(receipt?.documentId ?? "")), "the whole part");
      assert.equal(tries, 2);
      const least = "status" in fault && fault.status === 429 ? WAITS.crowdedWaitMs : 0;
      assert.ok(performance.now() - start >= least, "too many requests were sent again too early");
    }
  }));

test("a part is given up after the last attempt, or at once with the others when the storage refuses it", () =>
  inWorld(async ({ sdk, platform, sent }) => {
    const file = { data: new Blob(["a"]), filename: "a.txt" };
    let status = 503;
    platform.intercept(({ method }) => (method === "PUT" ? { status, body: "<Error/>" } : undefined));
    const later = await uploadErrorOf(sdk.libraries.upload(LIBRARY, [file]));
    assert.match(later.message, /^"a\.txt": the file storage answered HTTP 503/);
    assert.equal(later.retryable, true);
    assert.equal(later.code, null);
    assert.equal(sent().parts, ATTEMPTS);
    status = 403;
    const large = { data: new Blob([randomBytes(40 * PART_BYTES)]), filename: "a.txt" };
    const refused = await uploadErrorOf(sdk.libraries.upload(LIBRARY, [large]));
    assert.match(refused.message, /HTTP 403/);
    assert.equal(refused.retryable, false);
    // The others would leave beside as many parts of another file, if nothing stopped them.
    platform.intercept(() => undefined);
    await sdk.libraries.upload(LIBRARY, [{ data: new Blob([randomBytes(40 * PART_BYTES)]), filename: "b.txt" }]);
    assert.ok(sent().parts - ATTEMPTS - 40 < 20, "the other parts were still sent");
  }));

test("an error never shows the address of the storage", () =>
  inWorld(async ({ sdk, libraries }) => {
    // The error is the one of the runtime: Node writes the host in it, and Bun the whole address.
    libraries.uploadUrl = await nowhere();
    const error = await uploadErrorOf(sdk.libraries.upload(LIBRARY, [{ data: new Blob(["a"]), filename: "a.txt" }]));
    assert.match(error.message, /^"a\.txt": The file storage of Duale AI could not be reached/);
    assert.equal(error.retryable, true);
    const shown = inspect(error, { depth: 9, showHidden: true });
    assert.ok(!shown.includes(SECRET) && !shown.includes("127.0.0.1"), shown);
  }));

test("an ETag that cannot be read is an error that says so", () =>
  inWorld(async ({ sdk, platform, sent }) => {
    platform.intercept(({ method }) => (method === "PUT" ? { status: 200 } : undefined));
    const error = await uploadErrorOf(sdk.libraries.upload(LIBRARY, [{ data: new Blob(["a"]), filename: "a.txt" }]));
    assert.match(error.message, /ETag/);
    assert.equal(sent().parts, 1);
  }));

// A Worker has six requests that wait for their answer, at most:
// https://developers.cloudflare.com/workers/platform/limits/#simultaneous-open-connections
test("one call sends parts together, never more than a Worker can", () =>
  inWorld(async ({ attach, libraries, platform }) => {
    let now = 0;
    let most = 0;
    platform.intercept(async ({ method }) => {
      if (method !== "PUT") return undefined;
      now += 1;
      most = Math.max(most, now);
      await new Promise((resolve) => setTimeout(resolve, 10));
      now -= 1;
      return undefined;
    });
    const file = (name: string): FileInput => ({ data: new Blob([randomBytes(9 * PART_BYTES)]), filename: name });
    await attach(["a.bin", "b.bin", "c.bin", "d.bin"].map(file));
    assert.equal(libraries.documents.length, 4);
    assert.ok(most > 1 && most <= 6, `${most} at once`);
  }));

test("the Library of a new Task is not searched for files that an earlier try sent", () =>
  inWorld(async ({ sdk, platform }) => {
    await sdk.ask("Read it.", { files: [{ data: new Blob(["a"]), filename: "a.txt" }] });
    const first = (wanted: string): number =>
      platform.received.findIndex(({ method, path }) => method === wanted && path.includes(`/${LIBRARY}/documents`));
    assert.ok(first("GET") > first("POST"));
  }));

// The same request, sent again

test("the same request, sent again, uploads nothing and says the same", () =>
  inWorld(async ({ attach, libraries, sent, write }) => {
    const bytes = randomBytes(PART_BYTES + 1);
    const files = [
      fromPath(write("2025.pdf", bytes), "Contract in force"),
      { data: new Blob([bytes]), filename: "copy.pdf" },
    ];
    const first = await attach(files);
    const before = sent();
    assert.deepEqual(await attach(files), first);
    assert.deepEqual(sent(), before);
    assert.equal(libraries.documents.length, 2);
  }));

test("only the file that is new or different is sent again", () =>
  inWorld(async ({ attach, libraries, sent }) => {
    const same = { data: new Blob(["same"]), filename: "same.txt" };
    const [kept] = await attach([same, { data: new Blob(["old!"]), filename: "b.txt" }]);
    const before = sent().uploads;
    const files = [
      { data: new Blob(["new!"]), filename: "b.txt" },
      { data: new Blob(["more"]), filename: "c.txt" },
      same,
    ];
    const attachments = await attach(files);
    assert.equal(sent().uploads - before, 2);
    assert.equal(attachments[2]?.key, kept?.key);
    assert.deepEqual(
      attachments.map(({ key }) => String(libraries.bytes.get(key))),
      ["new!", "more", "same"],
    );
  }));

test("a file that failed is sent again only when Duale AI says that the same bytes can succeed", () =>
  inWorld(async ({ attach, libraries, sent }) => {
    const files = [{ data: new Blob(["bytes"]), filename: "scan.pdf" }];
    const again = (): Promise<unknown> => attach(files);
    libraries.refuse("scan.pdf", "DOCUMENT_PROCESSING_FAILED", "A fault in Duale AI caused the failure.", true);
    assert.equal((await uploadErrorOf(again())).retryable, true);
    await uploadErrorOf(again());
    assert.equal(sent().uploads, 2);
    // From now on, the documents that are there say that these bytes will never be read.
    libraries.refuse("scan.pdf", "ENCRYPTED_DOCUMENT", "The file is protected by a password.", false);
    const error = await uploadErrorOf(again());
    assert.equal(error.code, "ENCRYPTED_DOCUMENT");
    assert.equal(error.retryable, false);
    assert.equal(sent().uploads, 2);
  }));

test("a document that was created, then read before its lost answer came again, is found", () =>
  inWorld(async ({ attach, libraries, sent }) => {
    const files = [{ data: new Blob(["a"]), filename: "a.txt" }];
    // The same file is there already, and Duale AI could not read it.
    libraries.refuse("a.txt", "DOCUMENT_PROCESSING_FAILED", "A fault in Duale AI caused the failure.", true);
    await uploadErrorOf(attach(files));
    libraries.read = (document) => {
      if (document.failure === null) document.status = "ready";
    };
    let tries = 0;
    libraries.create = (request) => {
      tries += 1;
      if (tries > 1) return conflict("Document initial upload is terminal; start a new upload session");
      libraries.add(request);
      return { cut: true };
    };
    const [attachment] = await attach(files);
    assert.equal(tries, 2);
    assert.equal(sent().uploads, 2);
    assert.equal(attachment?.key, libraries.documents[1]?.document_id);
  }));

test("the documents of a Library come in few requests", () =>
  inWorld(async ({ attach, libraries, platform }) => {
    libraries.pageSize = Infinity;
    const one = { library_id: LIBRARY, filename: "old.txt", description: null, size_bytes: 1, tags: {}, failure: null };
    // As many as Duale AI gives at once: https://duale.ai/en/docs/libraries/limits#what-a-listing-or-a-preview-returns
    const old = Array.from({ length: 500 }, () => ({ ...one, document_id: randomUUID(), status: "ready" as const }));
    libraries.documents.push(...old);
    await attach([{ data: new Blob(["a"]), filename: "a.txt" }]);
    const upload = platform.received.findIndex(({ path }) => path.endsWith("/document-uploads"));
    const lists = platform.received.slice(0, upload).filter(({ method }) => method === "GET");
    assert.equal(lists.length, 1);
  }));

test("another conflict stays an error", () =>
  inWorld(async ({ attach, libraries }) => {
    libraries.create = () => conflict("Upload parts do not match the staged upload plan");
    const error = await uploadErrorOf(attach([{ data: new Blob(["a"]), filename: "a.txt" }]));
    assert.equal(error.code, "CONFLICT");
    assert.match(error.message, /^"a\.txt": .*Upload parts do not match/);
  }));

function conflict(detail: string): Answer {
  return { status: 409, json: { title: "Conflict", status: 409, detail, error_code: "CONFLICT" } };
}

// Until they are read

test("the attachments come once every document is ready", () =>
  inWorld(async ({ attach, libraries }) => {
    const seen: string[] = [];
    libraries.read = (document) => {
      if (document.status === "processing" && seen.length < 6) seen.push(document.filename);
      else document.status = document.status === "queued" ? "processing" : "ready";
    };
    const files = ["a.txt", "b.txt"].map((filename) => ({ data: new Blob([filename]), filename }));
    const attachments = await attach(files);
    assert.deepEqual(
      libraries.documents.map(({ status }) => status),
      ["ready", "ready"],
    );
    assert.deepEqual(
      attachments.map(({ filename }) => filename),
      ["a.txt", "b.txt"],
    );
  }));

test("a document that cannot be read gives its name, its code and the files that arrived", () =>
  inWorld(async ({ attach, libraries }) => {
    const detail = "The file is protected by a password, so Duale AI cannot read it. Remove the protection.";
    libraries.refuse("scan.pdf", "ENCRYPTED_DOCUMENT", detail, false);
    const files = ["a.txt", "scan.pdf", "c.txt"].map((filename) => ({ data: new Blob([filename]), filename }));
    const error = await uploadErrorOf(attach(files));
    assert.equal(error.filename, "scan.pdf");
    assert.equal(error.code, "ENCRYPTED_DOCUMENT");
    assert.equal(error.message, `"scan.pdf": ${detail}`);
    assert.equal(error.taskId, TASK);
    assert.equal(error.retryable, false);
    assert.equal(error.traceId, "0af7651916cd43dd8448eb211c80319c");
    assert.equal(error.problemDetails?.status, 422);
    assert.deepEqual(
      error.completedReceipts.map(({ filename, libraryId }) => [filename, libraryId]),
      [
        ["a.txt", LIBRARY],
        ["c.txt", LIBRARY],
      ],
    );
    const ids = new Set(libraries.documents.map(({ document_id }) => document_id));
    assert.ok(error.completedReceipts.every(({ documentId }) => ids.has(documentId)));
  }));

test("a document that somebody deletes in the meantime is an error, not an endless wait", () =>
  inWorld(async ({ attach, libraries }) => {
    libraries.read = () => {
      libraries.documents.length = 0;
    };
    const work = attach([{ data: new Blob(["a"]), filename: "a.txt" }], AbortSignal.timeout(5_000));
    const error = await uploadErrorOf(work);
    assert.match(error.message, /^"a\.txt": the document was deleted/);
  }));

// The end of a call

test("a file that cannot be sent gives those that arrived, also the one that was on its way", () =>
  inWorld(async ({ sdk, libraries, platform }) => {
    const { promise: exists, resolve: created } = Promise.withResolvers<undefined>();
    const { promise: isRefused, resolve: refuse } = Promise.withResolvers<undefined>();
    platform.on("libraries", "POST", `/v1/hpke/tenants/acme/${LIBRARY}/documents`, async ({ body }) => {
      const json = libraries.add(body as NewDocument);
      created(undefined);
      // The other file is refused while this receipt is on its way: a whole request comes and goes behind the refusal.
      await isRefused;
      await assert.rejects(sdk.libraries.list(), BusinessError);
      return { status: 202, json };
    });
    platform.intercept(async ({ method, body }) => {
      const text = String(Buffer.from(body));
      if (method !== "PUT" || text === "arrives") return undefined;
      await exists;
      refuse(undefined);
      return { status: 403 };
    });
    const files = ["arrives", "is refused"].map((text) => ({ data: new Blob([text]), filename: text }));
    const error = await uploadErrorOf(sdk.libraries.upload(LIBRARY, files));
    assert.equal(error.filename, "is refused");
    assert.deepEqual(error.completedReceipts, [
      { documentId: libraries.documents[0]?.document_id, libraryId: LIBRARY, filename: "arrives" },
    ]);
  }));

test("a file that Duale AI refuses keeps the reason and the name", () =>
  inWorld(async ({ sdk, platform }) => {
    const detail = "Document upload exceeds 524288000 byte limit";
    const json = { title: "Payload Too Large", status: 413, detail, error_code: "DOCUMENT_UPLOAD_TOO_LARGE" };
    platform.on("libraries", "POST", "/v1/hpke/tenants/acme/document-uploads", () => ({ status: 413, json }));
    const error = await uploadErrorOf(sdk.libraries.upload(LIBRARY, [{ data: new Blob(["a"]), filename: "film.mov" }]));
    assert.equal(error.filename, "film.mov");
    assert.equal(error.code, "DOCUMENT_UPLOAD_TOO_LARGE");
    assert.ok(error.message.startsWith('"film.mov": ') && error.message.includes(detail), error.message);
  }));

test("a call that fails before a file leaves names the Task, so that it can be sent again", () =>
  inWorld(async ({ attach, platform }) => {
    platform.on("libraries", "POST", "/v1/hpke/tenants/acme", () => ({ cut: true }));
    const work = attach([{ data: new Blob(["a"]), filename: "a.txt" }]);
    await assert.rejects(work, { name: "DualeAIConnectionError", taskId: TASK, retryable: true });
  }));

test("a refused permission stays an error of access, and no other file starts", () =>
  inWorld(async ({ sdk, platform, sent }) => {
    const json = problem(403, "AUTHORIZATION_FAILED", "library:upload is missing");
    platform.on("libraries", "POST", "/v1/hpke/tenants/acme/document-uploads", () => ({ status: 403, json }));
    const files = Array.from({ length: 50 }, () => ({ data: new Blob(["a"]), filename: "a.txt" }));
    await assert.rejects(sdk.libraries.upload(LIBRARY, files), DualeAIAuthError);
    assert.ok(sent().uploads < files.length, "the other files were still sent");
  }));

for (const moment of ["travels", "is read"]) {
  test(`the signal of the caller, or the end of the SDK, stops a file that ${moment}`, () =>
    inWorld(async ({ attach, libraries, platform }) => {
      let reached = Promise.withResolvers<undefined>();
      if (moment === "travels") {
        platform.intercept(({ method }) => {
          if (method !== "PUT") return undefined;
          reached.resolve(undefined);
          return new Promise(() => undefined);
        });
      } else {
        // Then the SDK waits before it asks again.
        libraries.read = () => {
          setTimeout(reached.resolve, 50);
        };
      }
      const files = [{ data: new Blob([randomBytes(9 * PART_BYTES)]), filename: "a.bin" }];
      const reason = new Error("enough");
      const caller = new AbortController();
      const slow = quickSdk(platform, { ...WAITS, documentPollMs: 60_000 });
      const givenUp = attach(files, caller.signal, slow);
      await reached.promise;
      caller.abort(reason);
      await assert.rejects(givenUp, (error) => error === reason);

      reached = Promise.withResolvers();
      const closed = attach(files, undefined, slow);
      closed.catch(() => undefined);
      await reached.promise;
      await slow.close();
      await assert.rejects(closed, /closed/);
    }));
}

// Without the modules of Node

test("a page hashes the same, one file at a time, and says that it has no disk", () =>
  inWorld(async ({ libraries, platform, folder, write }) => {
    // Another copy of the package, loaded where nothing gives the modules of Node.
    const copy = join(folder, "copy");
    cpSync(new URL("../dist", import.meta.url), join(copy, "dist"), { recursive: true });
    cpSync(new URL("../package.json", import.meta.url), join(copy, "package.json"));
    symlinkSync(new URL("../node_modules", import.meta.url), join(copy, "node_modules"));
    // A page reads no root file: the copy ships the root of the platform.
    writeFileSync(join(copy, "dist/shipped-roots.js"), SHIPPED_ROOT_MODULE);
    const getBuiltinModule = process.getBuiltinModule.bind(process);
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let page: typeof import("dualeai");
    let now = 0;
    let most = 0;
    try {
      Object.defineProperty(process, "getBuiltinModule", { value: undefined, configurable: true, writable: true });
      page = (await import(pathToFileURL(join(copy, "dist/index.js")).href)) as typeof page;
      const files = ["a", "b", "c"].map((text) => new File([text.repeat(PART_BYTES + 1)], `${text}.txt`));
      const contents = await Promise.all(files.map(async (one) => Buffer.from(await one.arrayBuffer())));
      crypto.subtle.digest = async (algorithm, data) => {
        // Only the hashes of the files count: the SDK hashes other data too, such as its roots.
        const bytes = ArrayBuffer.isView(data)
          ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
          : Buffer.from(data);
        if (!contents.some((content) => content.equals(bytes))) return digest(algorithm, data);
        now += 1;
        most = Math.max(most, now);
        await new Promise((resolve) => setTimeout(resolve, 5));
        now -= 1;
        return digest(algorithm, data);
      };
      // The Library checks each hash.
      const own = page.createSdk({ token: platform.token, endpoint: platform.endpoint });
      await own.libraries.upload(LIBRARY, files);
      assert.equal(libraries.documents.length, 3);
      assert.equal(most, 1);
      await assert.rejects(own.libraries.upload(LIBRARY, [fromPath(write("a.txt", "a"))]), {
        name: "LibraryUploadError",
        message: /^"a\.txt": fromPath\(\) finds no disk here/,
      });
    } finally {
      Object.defineProperty(process, "getBuiltinModule", {
        value: getBuiltinModule,
        configurable: true,
        writable: true,
      });
      crypto.subtle.digest = digest;
    }
  }));
