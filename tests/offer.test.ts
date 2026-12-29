// How the declared Tools are offered to the Tasks of the Agent.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { z } from "zod";
import { resolveConfig } from "../dist/config.js";
import { type Context, TIMING } from "../dist/context.js";
import { httpTransport } from "../dist/events/http-transport.js";
import { BusinessError } from "../dist/exceptions.js";
import type { AgentRegistrationMessage } from "../dist/models/bridge.types.js";
import { bridgeAgentRegistrationMessageSchema } from "../dist/models/bridge.zod.js";
import { toolHost, type ToolHost } from "../dist/tools/host.js";
import { completed, LiveTask } from "./support/live-task.ts";
import { startPlatform, TASKS, type Answer, type Platform } from "./support/platform.ts";
import { problem, until } from "./support/shared.ts";

const REGISTRATION = "/v1/hpke/agent/registration";
/** How long one offer holds. The clock stands still, so it holds until `passes()`, however slow the machine is. */
const HOLDS_MS = 6;

const clock = Date.now;
let now: number;
function passes(ms: number): void {
  now += ms;
}

let platform: Platform;
let host: ToolHost;
let context: Context;
/** The level of each line, but not the lines that announce another try. */
let logged: string[];
const timing = { ...TIMING, firstWaitMs: 1, lastWaitMs: 2, crowdedWaitMs: 1, offerMs: HOLDS_MS };
beforeEach(async () => {
  now = clock();
  Date.now = () => now;
  platform = await startPlatform();
  answerFirst();
  const lines: string[] = (logged = []);
  const write = (level: string) => () => void lines.push(level);
  const log = { debug: write("debug"), info: () => undefined, warn: write("warn"), error: write("error") };
  const { endpoint, token, trustedRootsFile } = platform;
  const transport = httpTransport(resolveConfig({ endpoint, token, trustedRootsFile }));
  context = { transport, timing, log, closed: new AbortController().signal };
  host = toolHost(context);
  declare("lookup_stock");
});
afterEach(async () => {
  await host.close();
  Date.now = clock;
  await platform.stop();
});

function declare(name: string): void {
  const inputSchema = z.object({});
  host.tool({ name, description: "Return the units available.", inputSchema, timeoutMs: 5_000 }, () => 3);
}
/** The first offers get these answers, in order. The platform accepts the others. */
function answerFirst(...answers: (Answer | Promise<Answer>)[]): void {
  platform.on("http-bridge", "POST", REGISTRATION, () => answers.shift() ?? { status: 202 });
}
function refused(status: number, code: string, detail: string): Answer {
  return { status, json: problem(status, code, detail) };
}
/** What Duale AI received. */
function offers(): AgentRegistrationMessage[] {
  return platform.received
    .filter(({ path }) => path === REGISTRATION)
    .map(({ body }) => bridgeAgentRegistrationMessageSchema.parse(body));
}
/** The names of the Tools of the last one. */
const offered = () =>
  offers()
    .at(-1)
    ?.tools.map(({ tool }) => tool.name);

test("the Tools are offered once for all the calls that ask at the same time, and again when one is added", async () => {
  await Promise.all([host.offer(undefined), host.offer(undefined), host.offer(undefined)]);
  await host.offer(undefined);
  assert.deepEqual(offered(), ["lookup_stock"]);
  assert.equal(offers().length, 1);

  declare("book_truck");
  await host.offer(undefined);
  // The whole set, since one offer replaces the last one.
  assert.deepEqual(offered(), ["book_truck", "lookup_stock"]);
  assert.equal(offers().length, 2);
});

test("a Tool added while the others are being offered is offered before the call goes on", async () => {
  const { promise, resolve } = Promise.withResolvers<Answer>();
  answerFirst(promise);
  const first = host.offer(undefined);
  await until(() => offers().length === 1);
  declare("book_truck");
  const second = host.offer(undefined);
  resolve({ status: 202 });
  await Promise.all([first, second]);
  assert.deepEqual(offered(), ["book_truck", "lookup_stock"]);
});

test("each offer names the Agent, one process, and the set of its Tools", async () => {
  await host.offer(undefined);
  declare("book_truck");
  await host.offer(undefined);
  const all = offers();
  assert.deepEqual(
    all.map(({ agent_id }) => agent_id),
    ["stock-desk", "stock-desk"],
  );
  assert.equal(new Set(all.map(({ process_id }) => process_id)).size, 1);
  assert.equal(new Set(all.map(({ config_hash }) => config_hash)).size, 2);
});

test("one offer keeps its ID when it is sent again, and the next one has its own", async () => {
  answerFirst(refused(503, "SERVICE_UNAVAILABLE", "Try again"));
  await host.offer(undefined);
  declare("book_truck");
  await host.offer(undefined);
  const [lost, repeated, next, ...others] = offers().map((one) => one.manifest_publication_id);
  assert.equal(repeated, lost);
  assert.notEqual(next, lost);
  assert.deepEqual(others, []);
});

test("a refused offer gives its reason to every caller, and the next call tries again", async () => {
  answerFirst(refused(422, "RESERVED_TOOL_NAME", "A Tool's name conflicts with a reserved name."));
  const outcomes = await Promise.allSettled([host.offer(undefined), host.offer(undefined)]);
  for (const outcome of outcomes) {
    assert.equal(outcome.status, "rejected");
    assert.ok(outcome.reason instanceof BusinessError);
    assert.equal(outcome.reason.code, "RESERVED_TOOL_NAME");
  }
  await host.offer(undefined);
  assert.equal(offers().length, 2);
});

test("a caller that gives up does not end the offer of the others", async () => {
  const { promise, resolve } = Promise.withResolvers<Answer>();
  answerFirst(promise);
  const patience = new AbortController();
  const reason = new Error("the visitor left");
  const impatient = host.offer(patience.signal);
  const patient = host.offer(undefined);
  await until(() => offers().length === 1);
  patience.abort(reason);
  await assert.rejects(impatient, (error) => error === reason);
  resolve({ status: 202 });
  await patient;
  assert.equal(offers().length, 1);
});

test("an offer that is too old is made again, also when the clock of the machine is set back", async () => {
  await host.offer(undefined);
  for (const ms of [HOLDS_MS, -3_600_000]) {
    const before = offers().length;
    await host.offer(undefined);
    assert.equal(offers().length, before);
    passes(ms);
    await host.offer(undefined);
    assert.equal(offers().length, before + 1, `${ms} ms`);
  }
});

test("the Tools are offered again while a Task is open, through a failure, and no more after its end", async () => {
  const live = new LiveTask();
  platform.on("http-bridge", "GET", `${TASKS}/order-1042`, () => live.answer);
  await host.offer(undefined);
  answerFirst(...Array.from({ length: timing.attempts }, () => refused(503, "SERVICE_UNAVAILABLE", "Try again")));
  host.serve("order-1042");
  const different = () => new Set(offers().map((one) => one.manifest_publication_id)).size;

  passes(HOLDS_MS);
  await until(() => different() === 3); // the first, the one that failed, and the one after it
  await host.offer(undefined); // waits for its answer
  passes(HOLDS_MS);
  await until(() => different() === 4);
  assert.deepEqual(logged, ["warn"]);

  live.send(completed("Done.", null));
  await live.left;
  passes(HOLDS_MS);
  await new Promise((resolve) => setTimeout(resolve, 3 * HOLDS_MS));
  assert.equal(different(), 4);
});

test("while a Task is open, no offer gets 240 seconds old, after which Duale AI forgets the Tools", async (t) => {
  let everyMs = 0;
  let tick = (): void => undefined;
  t.mock.method(globalThis, "setInterval", (run: () => void, ms: number) => {
    [tick, everyMs] = [run, ms];
  });
  t.mock.method(globalThis, "clearInterval", () => {
    tick = () => undefined;
  });
  platform.on("http-bridge", "GET", `${TASKS}/order-1042`, () => new LiveTask().answer);
  host = toolHost({ ...context, timing: TIMING });
  declare("lookup_stock");
  await host.offer(undefined);
  host.serve("order-1042");
  for (let last = now; offers().length < 5;) {
    const before = offers().length;
    passes(everyMs);
    assert.ok(now - last < 240_000, `${now - last} ms without an offer`);
    tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (offers().length > before) last = now;
  }
});

test("on Cloudflare Workers each request offers the Tools itself, since none can wait for another", async (t) => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  assert.ok(real);
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Cloudflare-Workers" } });
  t.after(() => {
    Object.defineProperty(globalThis, "navigator", real);
  });
  await Promise.all([host.offer(undefined), host.offer(undefined)]);
  assert.equal(offers().length, 2);
  await host.offer(undefined);
  assert.equal(offers().length, 2);
});
