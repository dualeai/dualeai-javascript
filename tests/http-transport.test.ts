import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, test } from "node:test";
import { inspect, promisify } from "node:util";
import { createSdk } from "dualeai";
import { resolveConfig } from "../dist/config.js";
import { httpTransport } from "../dist/events/http-transport.js";
import type { OutgoingRequest, Transport } from "../dist/events/transport.js";
import { BusinessError, DualeAIAuthError, DualeAIConnectionError, DualeAIError } from "../dist/exceptions.js";
import { nowhere, refused, startPlatform, TASKS, type Platform } from "./support/platform.ts";
import { problem, quickSdk, quiet } from "./support/shared.ts";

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
      headers: { "content-type": "application/json" },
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
  assert.deepEqual(platform.received[0]?.headers, { "last-event-id": "7" });
});

test("on the way, a request shows the SDK and nothing of its content", async () => {
  await send(transport, TASKS, { method: "POST", body: { objective: "a secret plan" } });
  assert.deepEqual(sent(), { exchanges: 1, keys: 1, requests: 1 });
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  for (const { url, headers, body } of platform.outer) {
    assert.equal(headers["user-agent"], `dualeai-js/${version}`, url);
    assert.equal(headers["authorization"], url === EXCHANGE ? `Bearer ${platform.token}` : undefined);
    const seen = Buffer.from(body).toString("latin1");
    for (const secret of ["a secret plan", "/tasks", platform.token]) assert.ok(!seen.includes(secret), url);
  }
});

test("the first call asks for the credential and the key at the same time", async () => {
  const arrived = new Set<string>();
  const both = Promise.withResolvers<undefined>();
  const toPlatform = globalThis.fetch;
  // Neither gets its answer before the other has left.
  globalThis.fetch = async (input, init) => {
    arrived.add(new URL(input instanceof Request ? input.url : input).pathname);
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
  platform.intercept(({ method, url }) => (method === "POST" && url === BRIDGE ? { status: 400 } : undefined));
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

test("a wrong clock is named, and nothing is sent again", async () => {
  // The encryption accepts a clock from 30 s ahead of the platform to 330 s behind it. The platform gives its time in
  // whole seconds.
  for (const [aheadMs, words] of [
    [60_000, /clock .* 6[01] s ahead/],
    [-400_000, /clock .* (?:399|400) s behind/],
    // The credential itself looks ended.
    [9 * 3_600_000, /clock .* s ahead/],
  ] as const) {
    platform.clockSkew(aheadMs);
    const before = sent();
    const error = await failureOf(send(transport, TASKS));
    assert.match(error.message, words);
    assert.equal(error.retryable, false);
    assert.equal(sent().requests, before.requests + 1);
    assert.equal(sent().exchanges, 1);
  }
  platform.clockSkew(-200_000);
  assert.equal((await send(transport, "/v1/hpke/none")).status, 404);
});

test("the time of Duale AI is known on a machine whose clock is wrong", async (t) => {
  // The platform tells whole seconds: the end of one shows what they cost.
  const at = Math.ceil(Date.now() / 1_000) * 1_000 - 1;
  const clock = Date.now;
  Date.now = () => at;
  t.after(() => {
    Date.now = clock;
  });
  assert.equal(transport.now(), at);
  for (const [aheadMs, shownMs] of [
    [20_000, 20_999],
    [-200_000, -199_001],
    [0, 999],
  ] as const) {
    platform.clockSkew(aheadMs);
    assert.equal((await send(transport, "/v1/hpke/none")).status, 404);
    assert.equal(at - transport.now(), shownMs);
  }
});

test("a request that arrived twice is an error that a later try can repair, and blames no clock", async () => {
  platform.intercept(({ method, url }) =>
    method === "POST" && url === BRIDGE ? { status: 409, body: "protected request replay rejected" } : undefined,
  );
  const error = await failureOf(send(transport, TASKS));
  assert.equal(error.retryable, true);
  assert.doesNotMatch(error.message, /clock/);
});

test("an answer from outside the encryption becomes an error that says who answered", async () => {
  const steps = { exchange: ["POST", EXCHANGE], key: ["GET", BRIDGE], request: ["POST", BRIDGE] } as const;
  const elsewhere = "https://platform.test/elsewhere";
  for (const [step, [method, url]] of Object.entries(steps)) {
    for (const [status, words, retryable] of [
      [429, /too many requests/, true],
      [503, /could not answer \(HTTP 503\)/, true],
      [403, /before Duale AI could read it \(HTTP 403\).*"endpoint"/, false],
      [302, /before Duale AI could read it \(HTTP 302\)/, false],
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

test("a connection that is lost and one that never opens are errors that a later try can repair", async () => {
  platform.on("http-bridge", "GET", "/v1/hpke/cut", () => ({ cut: true }));
  const alone = httpTransport(resolveConfig({ endpoint: await nowhere(), token: platform.token }));
  for (const work of [() => send(transport, "/v1/hpke/cut"), () => send(alone, "/v1/hpke/cut")]) {
    const error = await failureOf(work());
    assert.ok(error instanceof DualeAIConnectionError);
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

test("a request longer than the encryption accepts is refused before it leaves", async () => {
  platform.on("http-bridge", "POST", TASKS, ({ body }) => ({ status: 202, json: String(body).length }));
  const post = (length: number) => send(transport, TASKS, { method: "POST", body: "x".repeat(length) });
  // The two quotes of the JSON text count.
  const longest = await post(8 * MEBIBYTE - 2);
  assert.equal(await longest.json(), 8 * MEBIBYTE - 2);
  const before = platform.outer.length;
  const error = await failureOf(post(8 * MEBIBYTE - 1));
  assert.ok(error instanceof BusinessError);
  assert.match(error.message, /8388609 bytes/);
  assert.deepEqual([error.retryable, platform.outer.length], [false, before]);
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
  for (const status of [400, 403, 429, 503]) {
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

test("on Workers, no call waits for the connection of another one", async (t) => {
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
  // What arrived is shared.
  await twenty();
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
