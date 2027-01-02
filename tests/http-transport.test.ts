import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { inspect, promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { RESPONSE_MEDIA_TYPE } from "@dualeai/hpke-http/node";
import { createSdk } from "dualeai";
import { resolveConfig } from "../dist/config.js";
import { httpTransport } from "../dist/events/http-transport.js";
import type { OutgoingRequest, Transport } from "../dist/events/transport.js";
import { BusinessError, DualeAIAuthError, DualeAIConnectionError, DualeAIError } from "../dist/exceptions.js";
import { nowhere, refused, startPlatform, TASKS, type Platform } from "./support/platform.ts";
import { problem, quickSdk, quiet, USER_AGENT, withGlobals } from "./support/shared.ts";

const EXCHANGE = "https://platform.test/profile/v1/raw/platform-token";
const BRIDGE = "https://platform.test/http-bridge/v1/hpke";
const MEBIBYTE = 1024 * 1024;
const waiting = new AbortController().signal;

let platform: Platform;
let transport: Transport;
beforeEach(async () => {
  platform = await startPlatform();
  transport = open(platform.token);
});
afterEach(async () => {
  await platform.stop();
});

function open(token: string): Transport {
  return httpTransport(
    resolveConfig({ endpoint: platform.endpoint, trustedRootsFile: platform.trustedRootsFile, token }),
  );
}
function send(to: Transport, path: string, changes?: Partial<OutgoingRequest>, signal = waiting): Promise<Response> {
  return to.send("http-bridge", () => ({ method: "GET", path, ...changes }), signal);
}
/** How many HTTP requests of each kind were sent. */
function sent(): { exchanges: number; keys: number; requests: number } {
  const count = (method: string, url: string) =>
    platform.outer.filter((one) => one.method === method && one.url === url);
  // A call that fails on the key of the service leaves its exchange behind, which can reach the platform of the next
  // test.
  const ours = `Bearer ${platform.tokenOf("")}`;
  const exchanges = count("POST", EXCHANGE).filter(({ headers }) => headers["authorization"]?.startsWith(ours));
  return { exchanges: exchanges.length, keys: count("GET", BRIDGE).length, requests: count("POST", BRIDGE).length };
}
async function failureOf(work: Promise<unknown>): Promise<DualeAIError> {
  const error = await work.then(
    () => assert.fail("no failure"),
    (reason: unknown) => reason,
  );
  assert.ok(error instanceof DualeAIError, inspect(error));
  return error;
}
const hrefOf = (input: RequestInfo | URL): string => new URL(input instanceof Request ? input.url : input).href;
/** Stops the clock of this computer at a whole second, as the encryption tells the time. The result moves it. */
function stopClock(t: TestContext): (ms: number) => void {
  let now = Math.floor(Date.now() / 1_000) * 1_000;
  t.mock.method(Date, "now", () => now);
  return (ms) => {
    now += ms;
  };
}
function twenty(): Promise<number[]> {
  return Promise.all(Array.from({ length: 20 }, async () => (await send(transport, `${TASKS}/task-0001`)).status));
}

test("a service reads the request that was given, and its answer comes back", async () => {
  platform.on("http-bridge", "POST", TASKS, () => ({
    status: 202,
    json: { accepted: true },
    headers: { "x-trace": "abc" },
  }));
  const body = { objective: "Compare the offers — été 🚚", files: [], absent: undefined };
  const response = await send(transport, TASKS, { method: "POST", body });
  assert.equal(response.status, 202);
  assert.equal(response.headers.get("x-trace"), "abc");
  assert.deepEqual(await response.json(), { accepted: true });
  assert.deepEqual(platform.received, [
    {
      service: "http-bridge",
      method: "POST",
      path: TASKS,
      headers: { "content-type": "application/json", "user-agent": USER_AGENT },
      body: { objective: "Compare the offers — été 🚚", files: [] },
      identity: "service_account:stock-desk",
    },
  ]);
});

test("a stream gives its events as they come, and asks for the ones after the last that was read", async () => {
  const gate = Promise.withResolvers<undefined>();
  platform.on("http-bridge", "GET", `${TASKS}/task-0001`, () => ({
    events: (async function* () {
      yield "id: 8\ndata: first\n\n";
      await gate.promise;
      yield "id: 9\ndata: second\n\n";
    })(),
  }));
  const { body } = await send(transport, `${TASKS}/task-0001`, { lastEventId: "7" });
  assert.ok(body);
  const texts: string[] = [];
  for await (const part of body) {
    texts.push(new TextDecoder().decode(part));
    gate.resolve(undefined); // the second event leaves only after the first was read
  }
  assert.equal(texts.join(""), "id: 8\ndata: first\n\nid: 9\ndata: second\n\n");
  assert.deepEqual(platform.received[0]?.headers, { "last-event-id": "7", "user-agent": USER_AGENT });
});

test("on the way, a request shows the SDK and nothing of its content", async () => {
  await send(transport, TASKS, { method: "POST", body: { objective: "a secret plan" } });
  assert.deepEqual(sent(), { exchanges: 1, keys: 1, requests: 1 });
  for (const { url, headers, body } of platform.outer) {
    assert.equal(headers["user-agent"], USER_AGENT, url);
    assert.equal(headers["authorization"], url === EXCHANGE ? `Bearer ${platform.token}` : undefined);
    const seen = url + Buffer.from(body).toString("latin1");
    for (const secret of ["a secret plan", "/tasks", platform.token]) assert.ok(!seen.includes(secret), url);
  }
});

test("the first call asks for the credential and the key at the same time", async () => {
  const arrived = new Set<string>();
  const both = Promise.withResolvers<undefined>();
  const toPlatform = globalThis.fetch;
  // Neither gets its answer before the other has left.
  globalThis.fetch = async (input, init) => {
    arrived.add(hrefOf(input));
    if (arrived.size === 2) both.resolve(undefined);
    await both.promise;
    return toPlatform(input, init);
  };
  try {
    assert.equal((await send(transport, "/v1/hpke/none")).status, 404);
  } finally {
    globalThis.fetch = toPlatform;
  }
});

test("twenty calls after a revocation, or after a new key of the service, all succeed with one new credential", async () => {
  platform.on("http-bridge", "GET", `${TASKS}/task-0001`, () => ({ status: 200, json: {} }));
  const all = Array.from({ length: 20 }, () => 200);
  assert.deepEqual(await twenty(), all);
  assert.deepEqual(sent(), { exchanges: 1, keys: 1, requests: 20 });
  platform.revoke();
  assert.deepEqual(await twenty(), all);
  assert.equal(sent().exchanges, 2);
  platform.rotateKey();
  assert.deepEqual(await twenty(), all);
  assert.equal(platform.received.length, 60, "a request that was read is not sent again");
});

test("a request that cannot be opened twice is an error that a later try can repair", async () => {
  // The platform forgets each credential before the request that uses it.
  platform.intercept(({ method, url }) => {
    if (method === "POST" && url === BRIDGE) platform.revoke();
    return undefined;
  });
  const error = await failureOf(send(transport, TASKS));
  assert.ok(error instanceof DualeAIConnectionError);
  assert.equal(error.retryable, true);
  assert.equal(sent().requests, 2);
});

test("a 401 of the service gets a new credential once, for every call that was refused", async () => {
  const seen = new Set<string>();
  platform.on("http-bridge", "GET", /^\/v1\/hpke\/\d+$/, ({ path }) => {
    const status = seen.has(path) ? 200 : 401;
    seen.add(path);
    return { status };
  });
  const calls = Array.from({ length: 20 }, (_, i) => send(transport, `/v1/hpke/${i}`));
  for (const { status } of await Promise.all(calls)) assert.equal(status, 200);
  assert.deepEqual(sent(), { exchanges: 2, keys: 1, requests: 40 });
});

test("a 401 that asks for a stronger sign-in is an answer, and refuses no credential", async () => {
  const stronger = 'Bearer error="insufficient_user_authentication", acr_values="aal2"';
  const headers = { "www-authenticate": stronger };
  platform.on("http-bridge", "GET", "/v1/hpke/stronger", () => ({ status: 401, headers }));
  const response = await send(transport, "/v1/hpke/stronger");
  assert.deepEqual([response.status, response.headers.get("www-authenticate")], [401, stronger]);
  assert.deepEqual(sent(), { exchanges: 1, keys: 1, requests: 1 });
});

test("a service that refuses every credential does not start an exchange for each call", async () => {
  platform.on("http-bridge", "GET", "/v1/hpke/never", () => ({ status: 401 }));
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await send(transport, "/v1/hpke/never")).status, 401);
  }
  assert.equal(sent().exchanges, 2);
});

test("a service token revoked while it is used ends its calls with the words of Duale AI", async () => {
  assert.equal((await send(transport, "/v1/hpke/orders")).status, 404);
  const ended = problem(401, "AUTHENTICATION_FAILED", "The presented platform token is invalid or expired");
  platform.on("http-bridge", "GET", "/v1/hpke/orders", () => ({ status: 401, json: ended }));
  const words =
    "The service token ...k3Qz was revoked on 3 January 2027. An administrator can create a new one on the page of its account.";
  platform.intercept(({ url }) => (url === EXCHANGE ? refused(401, "AUTHENTICATION_FAILED", words) : undefined));
  const error = await failureOf(send(transport, "/v1/hpke/orders"));
  assert.ok(error instanceof DualeAIAuthError);
  assert.ok(error.message.includes(words), error.message);
  assert.deepEqual([error.code, error.retryable], ["AUTHENTICATION_FAILED", false]);
});

test("a wrong clock is named, and nothing is sent again", async (t) => {
  stopClock(t);
  await using sdk = quickSdk(platform, {});
  const task = sdk.openTask("order-1042");
  // The encryption accepts a clock from 30 s ahead of the platform to less than 330 s behind it ("Check the time" in
  // PROTOCOL.md of hpke-http).
  for (const [aheadMs, words] of [
    [31_000, /clock .* 31 s ahead/],
    [-330_000, /clock .* 330 s behind/],
    // The credential itself looks ended.
    [9 * 3_600_000, /clock .* 32400 s ahead/],
  ] as const) {
    platform.clockSkew(aheadMs);
    for (const work of [() => task.stop("No longer needed"), () => task.result()]) {
      const before = sent();
      const error = await failureOf(work());
      assert.match(error.message, words);
      assert.equal(error.retryable, false);
      assert.equal(sent().requests, before.requests + 1);
    }
    assert.equal(sent().exchanges, 1);
  }
  for (const aheadMs of [30_000, -329_000]) {
    platform.clockSkew(aheadMs);
    assert.equal((await send(transport, "/v1/hpke/none")).status, 404);
  }
});

test("a request that arrives too late is sent again, and no clock is blamed", async (t) => {
  const json = { task_id: "order-1042", accepted_at: "2026-12-27T10:00:00Z" };
  platform.on("http-bridge", "POST", `${TASKS}/order-1042/stop`, () => ({ status: 202, json }));
  const lines: string[] = [];
  const logger = { ...quiet, info: (line: string) => void lines.push(line) };
  await using sdk = quickSdk(platform, {}, logger);
  const move = stopClock(t);
  // None of these clocks is refused by itself.
  for (const aheadMs of [0, 29_000, -329_000]) {
    platform.clockSkew(aheadMs);
    // The machine sleeps once it has written the first request.
    let sleepMs = 400_000;
    platform.intercept(({ method, url }) => {
      if (method === "POST" && url === BRIDGE) {
        move(sleepMs);
        sleepMs = 0;
      }
      return undefined;
    });
    const before = sent().requests;
    await sdk.openTask("order-1042").stop("No longer needed");
    assert.equal(sent().requests, before + 2);
    assert.deepEqual(lines.splice(0), ["An encrypted request arrived too late at Duale AI. The SDK tries again."]);
  }
});

test("a request that arrives twice, or cut, is sent again", async () => {
  const json = { task_id: "order-1042", accepted_at: "2026-12-27T10:00:00Z" };
  platform.on("http-bridge", "POST", `${TASKS}/order-1042/stop`, () => ({ status: 202, json }));
  const toPlatform = globalThis.fetch;
  let times = 0;
  globalThis.fetch = async (input, init) => {
    if (init?.method !== "POST" || hrefOf(input) !== BRIDGE) return toPlatform(input, init);
    times += 1;
    const body = await new Response(init.body).arrayBuffer();
    if (times === 1) await toPlatform(input, { ...init, body });
    return toPlatform(input, { ...init, body: times === 2 ? body.slice(0, -1) : body });
  };
  const lines: string[] = [];
  const logger = { ...quiet, info: (line: string) => void lines.push(line) };
  await using sdk = quickSdk(platform, {}, logger);
  await sdk.openTask("order-1042").stop("No longer needed");
  assert.deepEqual(lines, [
    "Duale AI received a request twice. The SDK tries again.",
    "Duale AI could not open an encrypted request. The SDK tries again.",
  ]);
  assert.equal(times, 3);
});

test("a refusal without a word says what its status means", async () => {
  await using sdk = quickSdk(platform, { attempts: 1 });
  for (const [status, words, retryable] of [
    // The request reached another host of Duale AI.
    [421, /\(HTTP 421\).*"endpoint"/, false],
    [500, /could not answer\. HTTP 500\./, true],
    [503, /could not answer\. HTTP 503\./, true],
  ] as const) {
    platform.on("http-bridge", "POST", `${TASKS}/order-1042/stop`, () => ({ status }));
    const error = await failureOf(sdk.openTask("order-1042").stop("No longer needed"));
    assert.match(error.message, words);
    assert.equal(error.retryable, retryable);
  }
});

test("an answer from outside the encryption becomes an error that says who answered", async () => {
  const steps = { exchange: ["POST", EXCHANGE], key: ["GET", BRIDGE], request: ["POST", BRIDGE] } as const;
  const elsewhere = "https://platform.test/elsewhere";
  for (const [step, [method, url]] of Object.entries(steps)) {
    for (const [status, words, retryable] of [
      [429, /too many requests/, true],
      [503, /could not answer \(HTTP 503\)/, true],
      [403, /before Duale AI could read it \(HTTP 403\).*"endpoint"/, false],
      [400, /before Duale AI could read it \(HTTP 400\)/, false],
      [302, /before Duale AI could read it \(HTTP 302\)/, false],
      [
        200,
        step === "exchange" ? /could read it \(HTTP 200\)/ : /not come from Duale AI.*"endpoint"/,
        step !== "exchange",
      ],
    ] as const) {
      const fresh = open(platform.tokenOf(`${step}-${status}`));
      platform.intercept((request) =>
        request.method === method && request.url === url
          ? { status, headers: { location: elsewhere, "content-type": "text/html" }, body: "<p>blocked</p>" }
          : undefined,
      );
      const error = await failureOf(send(fresh, TASKS));
      assert.ok(error instanceof DualeAIConnectionError);
      assert.match(error.message, words, step);
      assert.equal(error.retryable, retryable, `${step} ${status}`);
      assert.equal(error.code, status === 429 ? "RATE_LIMIT_EXCEEDED" : null);
    }
  }
  assert.ok(!platform.outer.some((one) => one.url === elsewhere), "no redirect is followed");
});

test("what something on the way gives or changes is not taken for Duale AI's", async () => {
  const page = { headers: { "content-type": "text/html" }, body: "<p>Sign in to this network</p>" };
  const compressed = {
    headers: { "content-type": RESPONSE_MEDIA_TYPE, "content-encoding": "gzip" },
    body: gzipSync("an encrypted answer"),
  };
  for (const [step, answer] of [
    ["GET", page],
    ["POST", page],
    ["POST", compressed],
  ] as const) {
    platform.intercept(({ method, url }) =>
      method === step && url === BRIDGE ? { status: 200, ...answer } : undefined,
    );
    const error = await failureOf(send(open(platform.token), TASKS));
    assert.match(error.message, /did not come from Duale AI.*"endpoint"/);
    assert.equal(error.retryable, true);
  }
});

test("without any answer, the error names the address, and says why in the words of the system", async () => {
  platform.on("http-bridge", "GET", "/v1/hpke/cut", () => ({ cut: true }));
  const endpoint = await nowhere();
  const alone = httpTransport(resolveConfig({ endpoint, token: platform.token }));
  // One has its credential, and cannot get the key of the service: the encryption library drops why.
  const { credentials } = resolveConfig({ endpoint: platform.endpoint, token: platform.token });
  const keyless = httpTransport({ ...resolveConfig({ endpoint, token: platform.token }), credentials });
  for (const [way, address] of [
    [transport, platform.endpoint],
    [alone, endpoint],
    [keyless, endpoint],
  ] as const) {
    const error = await failureOf(send(way, "/v1/hpke/cut"));
    assert.ok(error instanceof DualeAIConnectionError);
    const [start, end] = [
      `Duale AI cannot be reached at ${address}: `,
      " Check this address, the network, and any proxy",
    ];
    assert.ok(error.message.startsWith(start) && error.message.includes(end), error.message);
    // Neither "fetch failed" nor nothing at all.
    const word = error.message.slice(start.length, error.message.indexOf(end));
    assert.match(word, /[a-z]{4}/i);
    assert.doesNotMatch(word, /fetch failed|no answer|[.?!]{2}$/);
    assert.equal(error.retryable, true);
    assert.ok(error.cause instanceof Error);
  }
});

test("a call that is given up throws the reason of its signal, wherever it was", async () => {
  const reason = new Error("the visitor left");
  const isReason = (error: unknown): boolean => error === reason;
  const already = AbortSignal.abort(reason);
  await assert.rejects(send(transport, "/v1/hpke/x", {}, already), isReason);
  await assert.rejects(transport.put("https://storage.test/part", new Blob(["abc"]), already), isReason);

  // During the exchange, then while the service works.
  for (const [name, stop] of Object.entries({ exchange: EXCHANGE, request: BRIDGE })) {
    const fresh = open(platform.tokenOf(`left-at-the-${name}`));
    const leaving = new AbortController();
    platform.intercept(({ url, method }) => {
      if (url === stop && method === "POST") leaving.abort(reason);
      return undefined;
    });
    await assert.rejects(send(fresh, "/v1/hpke/x", {}, leaving.signal), isReason);
  }

  platform.on("http-bridge", "GET", "/v1/hpke/open", () => ({
    events: (async function* () {
      yield "data: 1\n\n";
      await new Promise(() => undefined);
    })(),
  }));
  const leaving = new AbortController();
  const { body } = await send(transport, "/v1/hpke/open", {}, leaving.signal);
  assert.ok(body);
  const reader = body.getReader();
  await reader.read();
  leaving.abort(reason);
  await assert.rejects(reader.read(), isReason);
});

test("a request longer than Duale AI opens is refused before it leaves", async () => {
  platform.on("http-bridge", "POST", TASKS, ({ body }) => ({ status: 202, json: String(body).length }));
  const post = (length: number) => send(transport, TASKS, { method: "POST", body: "x".repeat(length) });
  // The two quotes of the JSON text count.
  const longest = await post(8 * MEBIBYTE - 2);
  assert.equal(await longest.json(), 8 * MEBIBYTE - 2);
  const before = platform.outer.length;
  const error = await failureOf(post(8 * MEBIBYTE - 1));
  assert.ok(error instanceof BusinessError);
  assert.match(error.message, /8388609 bytes/);
  assert.deepEqual([error.code, error.retryable, platform.outer.length], ["REQUEST_BODY_TOO_LARGE", false, before]);
});

test("a request that a service finds too large gets an error that names the size, and what to send instead", async () => {
  // Duale AI gives no `status` in this answer.
  const json = { title: "Request Entity Too Large", detail: "too large", error_code: "REQUEST_BODY_TOO_LARGE" };
  platform.on("http-bridge", "POST", TASKS, () => ({ status: 413, json }));
  const { endpoint, token, trustedRootsFile } = platform;
  const sdk = createSdk({ endpoint, token, trustedRootsFile, logger: quiet });
  await assert.rejects(sdk.ask("Compare the offers."), (error) => {
    assert.ok(error instanceof BusinessError);
    assert.match(error.message, /too large \(HTTP 413\).*"files"/);
    assert.equal(error.retryable, false);
    return true;
  });
  await sdk.close();
});

test("a part of a file goes to the storage with nothing of ours", async () => {
  const address = "https://storage.test/part?signature=abc";
  const response = await transport.put(address, new Blob(["abc"]), waiting);
  // The MD5 digest of "abc" (RFC 1321, A.5).
  assert.equal(response.headers.get("etag"), '"900150983cd24fb0d6963f7d28e17f72"');
  const part = platform.outer[0];
  assert.ok(part);
  assert.deepEqual([part.method, part.url, Buffer.from(part.body).toString()], ["PUT", address, "abc"]);
  assert.equal(part.headers["authorization"], undefined);
  assert.doesNotMatch(part.headers["user-agent"] ?? "", /dualeai/);

  platform.intercept(() => ({ status: 307, headers: { location: "https://storage.test/elsewhere" } }));
  assert.equal((await transport.put(address, new Blob(["abc"]), waiting)).status, 307);
  assert.equal(platform.outer.length, 2, "no redirect is followed");
});

test("no failure and no line of the log shows the token or the content of a request", async () => {
  const secrets = /dualeai_|a secret plan/;
  const lines: unknown[][] = [];
  const write = (...line: unknown[]) => void lines.push(line);
  const logger = { debug: write, info: write, warn: write, error: write };
  const failures: DualeAIError[] = [];
  async function fail(token: string): Promise<void> {
    await using sdk = quickSdk({ ...platform, token }, { attempts: 2, crowdedWaitMs: 1 }, logger);
    failures.push(await failureOf(sdk.ask("a secret plan")));
  }
  platform.on("http-bridge", "POST", TASKS, () => ({ cut: true }));
  await fail(platform.token);
  platform.clockSkew(60_000);
  await fail(platform.token);
  for (const status of [400, 403, 422, 429, 503]) {
    platform.intercept(() => ({ status, body: `Bearer ${platform.token}` }));
    await fail(platform.tokenOf(`f${status}`));
  }
  for (const shown of [...failures, lines, transport]) {
    assert.doesNotMatch(inspect(shown, { depth: Infinity, showHidden: true }) + JSON.stringify(shown), secrets);
  }
  assert.notEqual(lines.length, 0);
});

test("two tokens in one process never act for each other", async () => {
  const callers = ["stock-desk", "night-desk"].map((account) => ({ account, own: open(platform.tokenOf(account)) }));
  const calls = Array.from({ length: 50 }, () => callers).flat();
  await Promise.all(calls.map(({ account, own }) => send(own, `/v1/hpke/${account}`)));
  assert.equal(platform.received.length, 100);
  for (const { path, identity } of platform.received)
    assert.equal(identity, `service_account:${path.slice("/v1/hpke/".length)}`);
  assert.equal(sent().exchanges, 2);
});

test("the SDK objects of one token share the key of a service, also after one of them is closed", async () => {
  for (let i = 0; i < 3; i += 1) {
    const own = open(platform.token);
    assert.equal((await send(own, "/v1/hpke/none")).status, 404);
    own.close();
  }
  assert.deepEqual(sent(), { exchanges: 1, keys: 1, requests: 3 });
  // One of them asks for the new key of the service, and the other finds it.
  platform.rotateKey();
  for (const own of [open(platform.token), open(platform.token)]) {
    assert.equal((await send(own, "/v1/hpke/none")).status, 404);
  }
  assert.equal(sent().keys, 2);
});

test("a token that is refused costs no key to the SDK objects of another one", async () => {
  const other = open(platform.tokenOf("night-desk"));
  await send(other, "/v1/hpke/none");
  // Once a request was refused, no key comes any more.
  let isRefused = false;
  platform.intercept(({ method, url }) => {
    if (url !== BRIDGE) return undefined;
    if (method === "GET") return isRefused ? { status: 503 } : undefined;
    isRefused = true;
    return { status: 422 };
  });
  await failureOf(send(transport, "/v1/hpke/none"));
  platform.intercept(({ method }) => (method === "GET" ? { status: 503 } : undefined));
  assert.equal((await send(other, "/v1/hpke/none")).status, 404);
});

test("an SDK object that closes at any moment while its key arrives leaves the others a key that works", async () => {
  const toPlatform = globalThis.fetch;
  // One step later each time, until the close comes too late to end the call.
  for (let steps = 0, isSent = false; !isSent; steps += 1) {
    const token = platform.tokenOf(`closes-after-${steps}`);
    const own = open(token);
    globalThis.fetch = async (input, init) => {
      const response = await toPlatform(input, init);
      if (init?.method !== "GET" || hrefOf(input) !== BRIDGE) return response;
      const whole = new Response(await response.arrayBuffer(), response);
      void (async () => {
        for (let step = 0; step < steps; step += 1) await Promise.resolve();
        own.close();
      })();
      return whole;
    };
    try {
      isSent = await send(own, "/v1/hpke/none").then(
        () => true,
        () => false,
      );
    } finally {
      globalThis.fetch = toPlatform;
    }
    assert.equal((await send(open(token), "/v1/hpke/none")).status, 404, `closed after ${steps} steps`);
  }
});

test("each call of one moment leaves before the next one is encrypted, and other work goes on in between", async () => {
  await send(transport, "/v1/hpke/none");
  // What else the process does: one piece of work each time that the thread is free.
  let pieces = 0;
  let isOver = false;
  const work = (): void => {
    pieces += 1;
    if (!isOver) setImmediate(work);
  };
  const before: number[] = [];
  const toPlatform = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    before.push(pieces);
    return toPlatform(input, init);
  };
  work();
  try {
    await twenty();
  } finally {
    isOver = true;
    globalThis.fetch = toPlatform;
  }
  assert.equal(before.length, 20);
  assert.equal(new Set(before).size, 20, `pieces of work before each request: ${before.join()}`);
});

test("closing the SDK ends the request of a key that still runs", async () => {
  platform.intercept(({ method, url }) =>
    method === "GET" && url === BRIDGE ? new Promise(() => undefined) : undefined,
  );
  const asked = Promise.withResolvers<AbortSignal>();
  const toPlatform = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (hrefOf(input) === BRIDGE && init?.signal) asked.resolve(init.signal);
    return toPlatform(input, init);
  };
  const sdk = quickSdk(platform, {});
  const call = failureOf(sdk.openTask("order-1042").stop("No longer needed"));
  const signal = await asked.promise;
  await sdk.close();
  assert.equal(signal.aborted, true);
  assert.match((await call).message, /The SDK was closed/);
});

test("on Workers, no call waits for another one", async (t) => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  assert.ok(real);
  Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Cloudflare-Workers" }, configurable: true });
  t.after(() => {
    Object.defineProperty(globalThis, "navigator", real);
  });
  platform.on("http-bridge", "GET", `${TASKS}/task-0001`, () => ({ status: 200 }));
  const two = [1, 2].map(() => send(transport, `${TASKS}/task-0001`));
  for (const { status } of await Promise.all(two)) assert.equal(status, 200);
  assert.deepEqual(sent(), { exchanges: 2, keys: 2, requests: 2 });
  // What arrived is shared, and no call waits for the turn of another one, whose timers can be gone.
  await withGlobals({ setImmediate: () => undefined }, twenty);
  assert.deepEqual(sent(), { exchanges: 2, keys: 2, requests: 22 });
});

test("a place that refuses WebAssembly gets an error that says what to allow", async () => {
  // In a process of its own: the encryption starts once, and here it already runs.
  const script = `
    WebAssembly.instantiate = () => Promise.reject(new WebAssembly.CompileError("blocked by the policy"));
    globalThis.fetch = () => new Promise(() => undefined);
    const { resolveConfig } = await import("./dist/config.js");
    const { httpTransport } = await import("./dist/events/http-transport.js");
    const transport = httpTransport(resolveConfig({ token: "dualeai_test" }));
    const signal = new AbortController().signal;
    await transport.send("http-bridge", () => ({ method: "GET", path: "/x" }), signal).catch((error) => {
      console.log(error.name, error.retryable, error.message);
    });
    process.exit(0);`;
  const args = "Bun" in globalThis ? ["-e", script] : ["--input-type=module", "-e", script];
  const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: new URL("..", import.meta.url) });
  assert.match(stdout, /^ConfigurationError false .*'wasm-unsafe-eval'/);
});
