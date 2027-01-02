import assert from "node:assert/strict";
import { test } from "node:test";
import type { LibrariesClient } from "../dist/types.js";
import { startPlatform } from "./support/platform.ts";
import type { Answer, Platform } from "./support/platform.ts";
import { quickSdk, until } from "./support/shared.ts";

const LIBRARY = "0193b1f0-0000-7000-8000-000000000001";
const DOCUMENT = "376dbee0-d70a-52e4-a801-d9dd72a5a083";
const ROOT = "/v1/hpke/tenants/acme";

// The names of the customer, in every form that a tool could be tempted to change.
// JavaScript does not hold every whole number as large as the last one.
const TAGS = { customer_ref: "A-1", camelCase: true, "With Spaces": 2.5, created_at: "mine", serial: 2 ** 60 };

const LIBRARY_SENT = {
  id: LIBRARY,
  path: "contracts/2026",
  tags: TAGS,
  updated_by: "service_account:stock-desk",
  updated_at: "2026-12-27T20:00:00.123456Z",
  created_at: "2026-12-01T08:30:00+01:00",
  deleted_at: null,
};
const LIBRARY_READ = {
  id: LIBRARY,
  path: "contracts/2026",
  tags: TAGS,
  updatedBy: "service_account:stock-desk",
  updatedAt: new Date("2026-12-27T20:00:00.123Z"),
  createdAt: new Date("2026-12-01T07:30:00.000Z"),
};
const DOCUMENT_SENT = {
  document_id: DOCUMENT,
  library_id: LIBRARY,
  filename: "scan.pdf",
  description: null,
  content_type: "application/pdf",
  size_bytes: 1_200,
  page_count: 3,
  created_at: "2026-12-27T20:00:00Z",
  deleted_at: null,
  status: "ready",
  progress_pct: 100,
  failure: null,
  tags: TAGS,
};
const DOCUMENT_READ = {
  documentId: DOCUMENT,
  libraryId: LIBRARY,
  filename: "scan.pdf",
  description: null,
  contentType: "application/pdf",
  sizeBytes: 1_200,
  pageCount: 3,
  status: "ready",
  progressPct: 100,
  failure: null,
  tags: TAGS,
  createdAt: new Date("2026-12-27T20:00:00Z"),
};

async function withLibraries(run: (libraries: LibrariesClient, platform: Platform) => Promise<void>): Promise<void> {
  const platform = await startPlatform();
  const sdk = quickSdk(platform, { documentPollMs: 8 });
  try {
    await run(sdk.libraries, platform);
  } finally {
    await sdk.close();
    await platform.stop();
  }
}

/** Each request that the Libraries received, as `[method, path, body]`. */
function requests(platform: Platform): unknown[] {
  return platform.received.map(({ service, method, path, body }) => {
    assert.equal(service, "libraries");
    return body === undefined ? [method, path] : [method, path, body];
  });
}

test("each method on a Library sends one request and reads its answer", () =>
  withLibraries(async (libraries, platform) => {
    const sent = (status: number): Answer => ({ status, json: LIBRARY_SENT });
    platform.on("libraries", "POST", ROOT, () => sent(201));
    platform.on("libraries", "GET", ROOT, () => ({ status: 200, json: { libraries: [LIBRARY_SENT] } }));
    platform.on("libraries", "GET", `${ROOT}/${LIBRARY}`, () => sent(200));
    platform.on("libraries", "PATCH", `${ROOT}/${LIBRARY}`, () => sent(200));
    platform.on("libraries", "DELETE", `${ROOT}/${LIBRARY}`, () => ({ status: 204 }));

    assert.deepEqual(await libraries.create({ path: "contracts/2026" }), LIBRARY_READ);
    assert.deepEqual(await libraries.list(), [LIBRARY_READ]);
    assert.deepEqual(await libraries.get(LIBRARY), LIBRARY_READ);
    assert.deepEqual(await libraries.update(LIBRARY, { path: "contracts/2027" }), LIBRARY_READ);
    assert.deepEqual(await libraries.update(LIBRARY, { tags: TAGS }), LIBRARY_READ);
    assert.deepEqual(await libraries.update(LIBRARY, { tags: {} }), LIBRARY_READ);
    await libraries.delete(LIBRARY);
    assert.deepEqual(requests(platform), [
      ["POST", ROOT, { path: "contracts/2026" }],
      ["GET", ROOT],
      ["GET", `${ROOT}/${LIBRARY}`],
      ["PATCH", `${ROOT}/${LIBRARY}`, { path: "contracts/2027" }],
      ["PATCH", `${ROOT}/${LIBRARY}`, { tags: TAGS }],
      ["PATCH", `${ROOT}/${LIBRARY}`, { tags: {} }],
      ["DELETE", `${ROOT}/${LIBRARY}`],
    ]);
  }));

test("each method on a document sends one request and reads its answer", () =>
  withLibraries(async (libraries, platform) => {
    const list = `${ROOT}/${LIBRARY}/documents`;
    const cursor = "a+b/c=&d e";
    platform.on("libraries", "GET", list, () => ({
      status: 200,
      json: { documents: [DOCUMENT_SENT], next_cursor: cursor },
    }));
    platform.on("libraries", "GET", `${list}/${DOCUMENT}`, () => ({ status: 200, json: DOCUMENT_SENT }));
    platform.on("libraries", "DELETE", `${list}/${DOCUMENT}`, () => ({ status: 204 }));

    const page = { documents: [DOCUMENT_READ], nextCursor: cursor };
    assert.deepEqual(await libraries.listDocuments(LIBRARY), page);
    assert.deepEqual(await libraries.listDocuments(LIBRARY, { limit: 20, cursor: page.nextCursor }), page);
    assert.deepEqual(await libraries.listDocuments(LIBRARY, { cursor: null }), page);
    assert.deepEqual(await libraries.getDocument(LIBRARY, DOCUMENT), DOCUMENT_READ);
    await libraries.deleteDocument(LIBRARY, DOCUMENT);

    const asked = platform.received.map(({ path }) => new URL(path, platform.endpoint).searchParams);
    assert.deepEqual(asked.slice(0, 3).map(String), ["", String(new URLSearchParams({ limit: "20", cursor })), ""]);
    assert.deepEqual(requests(platform).slice(3), [
      ["GET", `${list}/${DOCUMENT}`],
      ["DELETE", `${list}/${DOCUMENT}`],
    ]);
  }));

test("a document says why it failed", () =>
  withLibraries(async (libraries, platform) => {
    const failure = {
      type: "about:blank",
      title: "Encrypted Document",
      status: 422,
      detail: "The file is protected by a password.",
      error_code: "ENCRYPTED_DOCUMENT",
      retryable: false,
      request_id: "request-1",
      trace_id: "0af7651916cd43dd8448eb211c80319c",
    };
    const json = { ...DOCUMENT_SENT, status: "failed", failure };
    platform.on("libraries", "GET", `${ROOT}/${LIBRARY}/documents/${DOCUMENT}`, () => ({ status: 200, json }));
    assert.deepEqual((await libraries.getDocument(LIBRARY, DOCUMENT)).failure, {
      code: "ENCRYPTED_DOCUMENT",
      title: "Encrypted Document",
      detail: "The file is protected by a password.",
      retryable: false,
      traceId: "0af7651916cd43dd8448eb211c80319c",
    });
  }));

for (const last of ["ready", "failed"]) {
  test(`waitForDocument() reads until the document is ${last}`, () =>
    withLibraries(async (libraries, platform) => {
      const statuses = ["queued", "queued", "processing", "a_word_of_a_later_version", last, "read too often"];
      platform.on("libraries", "GET", `${ROOT}/${LIBRARY}/documents/${DOCUMENT}`, () => ({
        status: 200,
        json: { ...DOCUMENT_SENT, status: statuses.shift() },
      }));
      assert.equal((await libraries.waitForDocument(LIBRARY, DOCUMENT)).status, last);
      assert.deepEqual(statuses, ["read too often"]);
    }));
}

test("waitForDocument() ends with the signal", () =>
  withLibraries(async (libraries, platform) => {
    const reason = new Error("enough");
    const controller = new AbortController();
    platform.on("libraries", "GET", `${ROOT}/${LIBRARY}/documents/${DOCUMENT}`, () => {
      if (platform.received.length === 2) controller.abort(reason);
      return { status: 200, json: { ...DOCUMENT_SENT, status: "processing" } };
    });
    const work = libraries.waitForDocument(LIBRARY, DOCUMENT, { signal: controller.signal });
    await assert.rejects(work, (error) => error === reason);
  }));

test("a signal ends every other call too, for its own reason", () =>
  withLibraries(async (libraries, platform) => {
    const reason = new Error("enough");
    const options = { signal: AbortSignal.abort(reason) };
    for (const call of [
      libraries.create({ path: "a" }, options),
      libraries.list(options),
      libraries.get(LIBRARY, options),
      libraries.update(LIBRARY, { tags: {} }, options),
      libraries.delete(LIBRARY, options),
      libraries.listDocuments(LIBRARY, options),
      libraries.getDocument(LIBRARY, DOCUMENT, options),
      libraries.deleteDocument(LIBRARY, DOCUMENT, options),
    ])
      await assert.rejects(call, (error) => error === reason);
    assert.deepEqual(platform.received, []);
  }));

test("upload() gives a receipt for each file, in their order, and adds no tag", () =>
  withLibraries(async (libraries, platform) => {
    const names = ["b.txt", "a.txt", "c.txt"];
    const id = (name: string): string => `376dbee0-d70a-52e4-a801-0000000000${names.indexOf(name)}0`;
    platform.on("libraries", "POST", `${ROOT}/document-uploads`, () => {
      const part = { part_number: 1, upload_url: "https://storage.test/1?signature=0f", offset: 0, length: 1 };
      const later = "2026-12-28T20:00:00Z";
      const json = { upload_id: DOCUMENT, parts: [part], expires_at: later, parts_expires_at: later };
      return { status: 201, json };
    });
    const arrived: string[] = [];
    platform.on("libraries", "POST", `${ROOT}/${LIBRARY}/documents`, async ({ body }) => {
      const { filename, tags } = body as { filename: string; tags?: object };
      assert.equal(tags, undefined);
      // The first file is the last one to arrive.
      if (filename === "b.txt") await until(() => arrived.length === 2);
      arrived.push(filename);
      const document_id = id(filename);
      const json = { document_id, library_id: LIBRARY, status: "queued", location: `documents/${document_id}` };
      return { status: 202, json };
    });
    const files = names.map((filename) => ({ data: new Blob(["x"]), filename }));
    assert.deepEqual(
      await libraries.upload(LIBRARY, files),
      names.map((filename) => ({ documentId: id(filename), libraryId: LIBRARY, filename })),
    );
  }));

test("what the developer gives wrongly is refused before any request", () =>
  withLibraries(async (libraries, platform) => {
    const wrong = (value: unknown): never => value as never;
    const calls: (() => Promise<unknown>)[] = [
      () => libraries.create(wrong({ pth: "a" })),
      () => libraries.create({ path: "a" }, wrong({ timeout: 3 })),
      () => libraries.list(wrong({ limit: 3 })),
      () => libraries.update(LIBRARY, wrong({ tag: {} })),
      () => libraries.listDocuments(LIBRARY, wrong({ next: "a" })),
      () => libraries.waitForDocument(LIBRARY, DOCUMENT, wrong({ timeoutMs: 3 })),
      () => libraries.upload(LIBRARY, wrong(["a.txt"])),
    ];
    for (const call of calls) await assert.rejects(call(), TypeError, String(call));
    assert.deepEqual(platform.outer, []);
  }));

test("an ID that could name something else in the address is refused before any request", () =>
  withLibraries(async (libraries, platform) => {
    for (const id of ["", ".", "..", "../x", "a/b", "a?b", "a#b", "%2e%2e", undefined as unknown as string]) {
      const calls: (() => Promise<unknown>)[] = [
        () => libraries.get(id),
        () => libraries.update(id, { tags: {} }),
        () => libraries.delete(id),
        () => libraries.upload(id, [{ data: new Blob(["a"]), filename: "a.txt" }]),
        () => libraries.listDocuments(id),
        () => libraries.getDocument(id, DOCUMENT),
        () => libraries.getDocument(LIBRARY, id),
        () => libraries.waitForDocument(LIBRARY, id),
        () => libraries.deleteDocument(LIBRARY, id),
      ];
      for (const call of calls)
        await assert.rejects(call(), { name: "TypeError", message: /not the ID/ }, `${id} ${String(call)}`);
    }
    assert.deepEqual(platform.outer, []);
  }));

test("what a later version adds to an answer is skipped", () =>
  withLibraries(async (libraries, platform) => {
    const json = { ...LIBRARY_SENT, owner: { name: "a" } };
    platform.on("libraries", "GET", ROOT, () => ({ status: 200, json: { libraries: [json], total: 1 } }));
    assert.deepEqual(await libraries.list(), [LIBRARY_READ]);
  }));
