// A host and its connection, in the process of the test: what it says to Duale AI, and what it does when something
// breaks. What only a real process shows is in `host-process.test.ts`.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter, getEventListeners } from "node:events";
import os, { hostname } from "node:os";
import { afterEach, test, type TestContext } from "node:test";
import { setTimeout as delay, setImmediate as turn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { HpkeEndpoint } from "#hpke-http";
import {
  BusinessError,
  ConfigurationError,
  createSdk,
  DualeAIAuthError,
  DualeAIConnectionError,
  DualeAIError,
  type DualeAISDK,
} from "dualeai";
import { z } from "zod";
import { TIMING } from "../dist/context.js";
import type { ToolCircuit, ToolHostClosed } from "../dist/models/bridge.types.js";
import type { ToolContext } from "../dist/types.js";
import { type Hosted, startHosted as start, stopHosted, TASK } from "./support/hosted.ts";
import { EXPIRED } from "./support/keys.ts";
import { type OuterAnswer, recordOf, refused, TASKS } from "./support/platform.ts";
import { LONG, problem, until, withGlobals } from "./support/shared.ts";
import { type Answers, receipt, type ToolCall, usualAnswers } from "./support/tool-calls.ts";

type Run = (input: { sku: string }, context: ToolContext) => unknown;

const LOOKUP = {
  name: "lookup_stock",
  description: "Return the units available.",
  inputSchema: z.object({ sku: z.string() }),
  timeoutMs: 60_000,
};
const UNITS = { sku: "sku-1", available: 3 };
const ANSWER = { type: "success", output: UNITS };
const units: Run = () => UNITS;
const OTHER_TASK = "task-000000000002";

afterEach(stopHosted);

const { Bun: bun } = globalThis as { readonly Bun?: { gc(isWhole: true): void } };
if (bun === undefined) setFlagsFromString("--expose-gc");
/** Frees the memory that nothing holds. */
const collect =
  bun === undefined
    ? (runInNewContext("gc") as () => void)
    : () => {
        bun.gc(true);
      };

const whose = ({ id, taskId }: ToolCall): string => `(service_account:web-shop, Task ${taskId}, call ${id})`;
const registered = ({ platform }: Hosted): number => platform.toolCalls.registrations.length;
/** What a host last said on its newest connection that Duale AI may offer. */
const allowed = ({ platform: { toolCalls } }: Hosted): number | undefined =>
  toolCalls.log
    .flatMap(({ link, message }) =>
      link === toolCalls.opened && message.type === "slots" ? [message.offers_allowed] : [],
    )
    .at(-1);
/** How many Tasks were handed over so far. */
const submitted = ({ platform }: Hosted): number =>
  platform.received.filter(({ method, path }) => method === "POST" && path === TASKS).length;
const messages = (lines: Hosted["logged"]): string[] => lines.map(({ message }) => message);
const warnings = ({ logged }: Hosted): string[] => messages(logged.filter(({ level }) => level === "warn"));
const cuts = ({ debugged }: Hosted): string[] => messages(debugged).filter((line) => line.includes("was cut"));

const NO_RIGHT = problem(403, "AUTHORIZATION_FAILED", "The caller lacks permission for this request.");
/** Refuses what this Agent registers, and takes the rest. */
function refusing(agentId: string, why: ToolHostClosed["problem"]): Answers {
  return (message, link) => {
    const named = "registrations" in message ? message.registrations : [];
    const numbers = named.filter(({ agent_id }) => agent_id === agentId).map(({ registration }) => registration);
    return usualAnswers(message, link).map((answer) =>
      answer.type === "registered" && numbers.includes(answer.registration)
        ? { type: "closed", registration: answer.registration, problem: why }
        : answer,
    );
  };
}
/** The token lost its right for one Agent: Duale AI ends what it registered, then gives its calls to other hosts. */
function deny({ platform }: Hosted, agentId: string, calls: readonly ToolCall[]): void {
  for (const link of platform.toolCalls.links) {
    for (const [registration, { agent_id }] of [...link.registrations]) {
      if (agent_id === agentId) link.say({ type: "closed", registration, problem: NO_RIGHT });
    }
  }
  for (const call of calls) call.stop("moved");
}

/** `sdk` declares one Tool and serves it, for every Task of its Agent. */
async function serve(
  hosted: Hosted,
  run: Run = units,
  sdk: DualeAISDK = hosted.sdk,
  name = LOOKUP.name,
): Promise<{ served: Promise<void> }> {
  const before = registered(hosted);
  sdk.tool({ ...LOOKUP, name }, run);
  const served = sdk.serveTools();
  // Whoever waits for it hears of it.
  served.catch(() => undefined);
  await until(() => registered(hosted) > before);
  return { served };
}
/** Declares Tools of 15 KB each, near the most that Duale AI takes of one. */
function declareLarge(sdk: DualeAISDK, count: number, from = 0): void {
  const inputSchema = z.object({ sku: z.string().meta({ description: "x".repeat(15_000) }) });
  for (let index = from; index < from + count; index += 1) {
    sdk.tool({ ...LOOKUP, name: `lookup_${index}`, inputSchema }, units);
  }
}
/** A call that runs until the test ends it, or until its signal does. */
function held(ignoresSignal = false) {
  const release = Promise.withResolvers<unknown>();
  const reasons: string[] = [];
  let starts = 0;
  let leftMs = (): number => Number.NaN;
  const run: Run = async (_input, { signal, remainingMs }) => {
    starts += 1;
    leftMs = remainingMs;
    signal.addEventListener("abort", () => {
      reasons.push((signal.reason as Error).name);
      if (!ignoresSignal) release.reject(signal.reason);
    });
    return release.promise;
  };
  return {
    run,
    release: release.resolve,
    reasons,
    get starts() {
      return starts;
    },
    /** What the function reads of its time. */
    leftMs: () => leftMs(),
  };
}

test("whoever is on the way sees the SDK and nothing else of a connection", async () => {
  const hosted = await start();
  const { platform } = hosted;
  await serve(hosted);
  platform.toolCalls.cut();
  await until(() => platform.toolCalls.opened === 2);
  const openings = platform.outer.filter(({ headers }) => headers["upgrade"] !== undefined);
  const ofRuntime =
    /^(accept|accept-language|accept-encoding|cache-control|connection|host|pragma|sec-(fetch|websocket)-[a-z]+|upgrade)$/;
  for (const { headers } of openings) {
    assert.deepEqual(
      Object.keys(headers)
        .filter((name) => !ofRuntime.test(name))
        .toSorted(),
      ["user-agent"],
    );
  }
});

test("every message of one call has the fields of the contract", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  const run = { tool_call_id: "0f".repeat(32), run: 2 };
  // Written by hand on both sides: the stand-in checks with the same generated schemas as the SDK.
  toolCalls.answer = () => [];
  const { served } = await serve(hosted);
  const [link] = toolCalls.links;
  // The host chooses it.
  const registration = toolCalls.registrations[0]?.registration;
  link?.write({ type: "registered", registration, tools_id: "3c1d" });
  link?.write({
    type: "offer",
    ...run,
    registration,
    task_id: "order-1042",
    tool_name: "lookup_stock",
    input: { sku: "sku-1" },
    remaining_ms: 5_000,
    started_by: { id: "user:1" },
    corrected_by: [{ id: "user:2" }],
  });
  await until(() => toolCalls.said("confirm").length === 1);
  link?.write({ type: "start", ...run });
  await until(() => toolCalls.said("result").length === 1);
  // No heartbeat is due for a minute.
  link?.write({ type: "heartbeat_request" });
  await until(() => toolCalls.said("heartbeat").length === 1 && allowed(hosted) === 101);
  link?.write({ type: "receipt", ...run, refused_because: null });
  await hosted.sdk.close();
  await served;
  await until(() => toolCalls.links.length === 0);

  const [hello] = toolCalls.said("hello");
  assert.ok(hello !== undefined);
  const { process_id } = hello;
  assert.match(process_id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  const properties = { sku: { type: "string" } };
  const parameters = { type: "object", properties, required: ["sku"], additionalProperties: false };
  const tool = { name: "lookup_stock", description: "Return the units available.", parameters };
  const registrations = [{ registration, agent_id: "stock-desk", tools: [{ tool, timeout_seconds: 60 }] }];
  const host = { process_id, machine_name: hostname() };
  // The last one of each type: other tests say in which order they come.
  assert.deepEqual(
    new Map(toolCalls.log.map(({ message }) => [message.type, message])),
    new Map<string, unknown>([
      ["opened", { type: "opened" }],
      ["hello", { type: "hello", number: 1, ...host, registrations, runs: [] }],
      ["slots", { type: "slots", offers_allowed: 101, stopping: false }],
      ["confirm", { type: "confirm", ...run }],
      ["result", { type: "result", ...run, result: { type: "success", output: UNITS } }],
      ["heartbeat", { type: "heartbeat", number: 2, runs: [run] }],
      ["unregister", { type: "unregister", registration }],
      ["ended", { type: "ended", code: 1000 }],
    ]),
  );
});

test("a name of the machine that is too long is cut", async (t) => {
  t.mock.method(os, "hostname", () => "x".repeat(300));
  const hosted = await start();
  await serve(hosted, units);
  // What the published schema takes.
  const names = hosted.platform.toolCalls.said("hello").map(({ machine_name }) => machine_name);
  assert.deepEqual(names, ["x".repeat(255)]);
});

// One connection for everything

test("one connection carries every Task and every Agent of a token, and all of them come back after a cut", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, units);
  await Promise.all([hosted.ask(TASK), hosted.ask(OTHER_TASK)]);
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }), "read_invoice");
  assert.equal(toolCalls.opened, 1);

  toolCalls.cut();
  await until(() => toolCalls.opened === 2 && registered(hosted) === 3);
  const [first, second] = toolCalls.said("hello");
  assert.equal(second?.process_id, first?.process_id);
  // Duale AI named each set of Tools: nobody sends them twice.
  assert.deepEqual(
    second?.registrations.map(({ tools, tools_id }) => [tools, tools_id]),
    [
      [undefined, "set of lookup_stock"],
      [undefined, "set of lookup_stock"],
      [undefined, "set of read_invoice"],
    ],
  );
  await until(() => allowed(hosted) === 100);
  const others = [{ taskId: OTHER_TASK }, { agentId: "invoice-desk", tool: "read_invoice" }];
  for (const request of [{}, ...others]) assert.deepEqual(await hosted.call(request).result(), ANSWER);
  // Duale AI counts its offers on each connection.
  toolCalls.cut();
  await until(() => toolCalls.opened === 3 && allowed(hosted) === 100);
});

test("a Task that is asked for twice at once has one registration, which one caller that gives up does not end", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  toolCalls.lose("registered");
  hosted.sdk.tool(LOOKUP, units);
  const [caller, reason] = [new AbortController(), new Error("the visitor left")];
  const [leaving, staying] = [hosted.sdk.ask("Work.", { taskId: TASK, signal: caller.signal }), hosted.ask()];
  await until(() => registered(hosted) === 1);
  caller.abort(reason);
  await assert.rejects(leaving, (error) => error === reason);
  const registration = toolCalls.registrations[0]?.registration ?? 0;
  toolCalls.links[0]?.say({ type: "registered", registration, tools_id: "3c1d" });
  await staying;
  const named = [...toolCalls.said("hello"), ...toolCalls.said("register")].flatMap(
    ({ registrations }) => registrations,
  );
  assert.deepEqual(
    named.map(({ task_id }) => task_id),
    [TASK],
  );
  hosted.end();
  // Nothing is left to host, and Duale AI knows it.
  await until(() => toolCalls.links.length === 0);
  assert.deepEqual(toolCalls.said("unregister"), []);
});

test("a Tool that is declared later is there for the next Task", async () => {
  const hosted = await start();
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  hosted.sdk.tool({ ...LOOKUP, name: "refund" }, units);
  await hosted.ask(OTHER_TASK);
  assert.deepEqual(
    hosted.platform.toolCalls.registrations.map(({ task_id, tools }) => [task_id, tools?.map(({ tool }) => tool.name)]),
    [
      [TASK, ["lookup_stock"]],
      [OTHER_TASK, ["lookup_stock", "refund"]],
    ],
  );
});

test("a Task that Duale AI refuses keeps no Tool, and one that runs keeps its own when it is sent again", async () => {
  const hosted = await start();
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  const refused = { status: 402, json: problem(402, "BILLING_LIMIT_EXCEEDED", "Reload the wallet.") };
  hosted.platform.on("http-bridge", "POST", /tasks$/, () => refused);
  for (const taskId of [TASK, OTHER_TASK]) await assert.rejects(hosted.ask(taskId), BusinessError);
  await until(() => registered(hosted) === 1);
  assert.deepEqual(await hosted.call().result(), ANSWER);
});

test("ask() beside serveTools() adds no registration, and waits until Duale AI has the Tools", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  toolCalls.lose("registered");
  await serve(hosted);
  const asked = hosted.ask();
  // This reading leaves after everything that the SDK sent before.
  await assert.rejects(hosted.sdk.openTask(OTHER_TASK).result(), BusinessError);
  assert.equal(submitted(hosted), 0);
  toolCalls.cut();
  await asked;
  assert.equal(registered(hosted), 1);
  assert.deepEqual(await hosted.call().result(), ANSWER);
});

test("an SDK that closes ends its own Tools alone, and a later one goes on with the same host", LONG, async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  const { served } = await serve(hosted);
  const other = hosted.another({ agentId: "invoice-desk" });
  const still = await serve(hosted, units, other);
  await hosted.sdk.close();
  await served;
  await until(() => registered(hosted) === 1);
  assert.deepEqual(await hosted.call({ agentId: "invoice-desk" }).result(), ANSWER);

  await other.close();
  await still.served;
  await until(() => toolCalls.links.length === 0);
  assert.equal(toolCalls.opened, 1);

  await serve(hosted, units, hosted.another({ agentId: "contract-desk" }));
  const [first, second] = toolCalls.said("hello");
  assert.equal(second?.process_id, first?.process_id);
  // No registration ever gets the number of another one.
  const numbers = [...toolCalls.said("hello"), ...toolCalls.said("register")].flatMap(({ registrations }) =>
    registrations.map(({ registration }) => registration),
  );
  assert.equal(new Set(numbers).size, 3);
});

test("an SDK that closes ends the Tools of each Task with its own functions", async () => {
  const hosted = await start({ closeMs: 60_000 });
  const { toolCalls } = hosted.platform;
  const one = held();
  hosted.sdk.tool(LOOKUP, one.run);
  for (const taskId of [TASK, OTHER_TASK]) await hosted.ask(taskId);
  const call = hosted.call();
  await until(() => one.starts === 1);
  const closed = hosted.sdk.close();
  // The other Task has no function to wait for.
  await until(() => registered(hosted) === 1);
  assert.equal(toolCalls.registrations[0]?.task_id, TASK);
  one.release(UNITS);
  assert.deepEqual(await call.result(), ANSWER);
  await closed;
});

test("close() ends the connection that waits for the next Task, and waits until Duale AI hears it", async (t: TestContext) => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000, muteMs: 60_000, lingerMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  const [link] = toolCalls.links;
  hosted.end();
  // It goes on without the Tools of any Task.
  link?.say({ type: "heartbeat_request" });
  await until(() => toolCalls.said("heartbeat").length === 1);
  link?.say({ type: "heartbeat_request" });
  await until(() => allowed(hosted) === 0);
  link?.hang();
  // Nothing is left to say but goodbye.
  const goodbyes = t.mock.method(WebSocket.prototype, "send").mock;
  let isClosed = false;
  const closed = hosted.sdk.close().then(() => (isClosed = true));
  await until(() => goodbyes.callCount() === 1);
  // Longer than a `close()` that waits for nothing.
  await assert.rejects(hosted.another().openTask(OTHER_TASK).result(), BusinessError);
  assert.equal(isClosed, false);
  link?.resume();
  await closed;
  await until(() => toolCalls.links.length === 0);
  assert.deepEqual(toolCalls.log.at(-1)?.message, { type: "ended", code: 1000 });
});

test("a host that stops waits for the receipt of its last result, which still counts", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  toolCalls.lose("receipt");
  const one = held();
  await serve(hosted, one.run);
  const call = hosted.call();
  await until(() => one.starts === 1);
  const closed = hosted.sdk.close();
  one.release(UNITS);
  assert.deepEqual(await call.result(), ANSWER);
  toolCalls.links[0]?.say(receipt({ tool_call_id: call.id, run: 1 }, null));
  await closed;
  assert.match(messages(hosted.logged).at(-1) ?? "", /^"lookup_stock" answered in \d\.\d s\. /);
});

test("a Task that ends while its function runs stops this function alone, and the log says for what", async () => {
  const hosted = await start();
  const [one, other] = [held(), held()];
  hosted.sdk.tool(LOOKUP, (input, context) => (context.taskId === TASK ? one : other).run(input, context));
  for (const taskId of [TASK, OTHER_TASK]) await hosted.ask(taskId);
  const [call, still] = [hosted.call(), hosted.call({ taskId: OTHER_TASK })];
  await until(() => one.starts === 1 && other.starts === 1);
  hosted.end();
  await until(() => warnings(hosted).length > 0);
  assert.deepEqual([one.reasons, call.results], [["AbortError"], []]);
  const lines = warnings(hosted);
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.ok(lines[0]?.endsWith(` s, for nothing: its Task had ended. ${whose(call)}`), lines[0]);
  other.release(UNITS);
  assert.deepEqual([await still.result(), other.reasons], [ANSWER, []]);
});

test("a result counts when its receipt comes behind the end of its Task", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  toolCalls.lose("receipt");
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  const call = hosted.call();
  await call.result();
  const [link] = toolCalls.links;
  hosted.end();
  link?.say(receipt({ tool_call_id: call.id, run: 1 }, null));
  await until(() => toolCalls.links.length === 0);
  assert.match(messages(hosted.logged).at(-1) ?? "", /^"lookup_stock" answered in \d\.\d s\. /);
});

test("the function sees the asynchronous context of whoever called ask()", async () => {
  const hosted = await start();
  const visitor = new AsyncLocalStorage<string>();
  hosted.sdk.tool(LOOKUP, () => ({ visitor: visitor.getStore() ?? "nobody" }));
  await visitor.run("Alice", () => hosted.ask());
  await visitor.run("Bob", () => hosted.ask(OTHER_TASK));
  for (const [taskId, name] of [
    [TASK, "Alice"],
    [OTHER_TASK, "Bob"],
  ] as const) {
    assert.deepEqual(await hosted.call({ taskId }).result(), { type: "success", output: { visitor: name } });
  }
});

// Before the Task

test("a Task is submitted only once Duale AI has its Tools, also when it forgot those that it knew", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  /** The connection that was open when each Task came. */
  const connections: number[] = [];
  hosted.platform.on("http-bridge", "POST", TASKS, () => {
    connections.push(toolCalls.opened);
    return { status: 202 };
  });
  toolCalls.lose("registered");
  hosted.sdk.tool(LOOKUP, units);
  const first = hosted.ask();
  await until(() => registered(hosted) === 1 && toolCalls.said("slots").length === 1);
  toolCalls.cut();
  await first;
  // It does not know the name of the same Tools, which leave whole, and says no more.
  toolCalls.answer = (message, link) =>
    message.type === "register"
      ? message.registrations.flatMap(({ registration, tools }) =>
          tools === undefined ? [{ type: "registered", registration, tools_id: null }] : [],
        )
      : usualAnswers(message, link);
  const second = hosted.ask(OTHER_TASK);
  await until(() => toolCalls.said("register").length === 2);
  toolCalls.cut();
  await second;
  assert.deepEqual(connections, [2, 3]);
});

test("the request of a Task leaves as soon as Duale AI has its Tools: what protects it is there by then", async () => {
  const hosted = await start();
  const { toolCalls, outer } = hosted.platform;
  const keys = (): number =>
    outer.filter(({ method, url, headers }) => method === "GET" && url.endsWith("/hpke") && !headers["upgrade"]).length;
  toolCalls.lose("registered");
  hosted.sdk.tool(LOOKUP, units);
  const asked = hosted.ask();
  // One for the connection, and one for the request.
  await until(() => keys() === 2);
  await until(() => registered(hosted) === 1);
  toolCalls.cut();
  await asked;
  assert.equal(keys(), 2);
});

test("a Tool that Duale AI refuses is named in the error, and no Task starts", async () => {
  const hosted = await start();
  const { toolCalls, received } = hosted.platform;
  const message = "Input should be an object";
  const field = "registrations[0].tools[1].tool.parameters.properties.sku";
  const errors = [{ message, details: `\`${field}\` is not valid: ${message}`, field }];
  const why = { ...problem(422, "VALIDATION_ERROR", "The registration of the Tools is not valid."), errors };
  toolCalls.answer = refusing("stock-desk", why);
  hosted.sdk.tool(LOOKUP, units);
  hosted.sdk.tool({ ...LOOKUP, name: "refund" }, units);
  await assert.rejects(hosted.ask(), (error) => {
    assert.ok(error instanceof BusinessError);
    assert.equal(error.code, "VALIDATION_ERROR");
    const text = `The registration of the Tools is not valid. "refund" parameters.properties.sku: ${message}.`;
    assert.equal(error.message, `Duale AI refused the request. ${text}`);
    return true;
  });
  assert.deepEqual(received, []);
  // The Agent of another SDK, on the same connection, is not touched.
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }));
});

test("an Agent whose Tools the token may not host is named, before and after the Tools were taken", async () => {
  const hosted = await start();
  const { platform, sdk, logged } = hosted;
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }));
  const { served } = await serve(hosted);
  const message = `The token that ends in ${platform.token.slice(-4)} may not host Tools for Agent stock-desk: it needs agent:register_tools. Check the Agent: DUALEAI_AGENT_ID or createSdk({ agentId }) names it, by the ID on its page in the Platform. Without this setting, the SDK uses the ID of the token's service account.`;
  const refusal = (error: unknown): boolean => {
    assert.ok(error instanceof DualeAIAuthError);
    assert.equal(error.message, message);
    assert.equal(error.code, "AUTHORIZATION_FAILED");
    return true;
  };
  deny(hosted, "stock-desk", []);
  await assert.rejects(served, refusal);
  assert.deepEqual(
    logged.filter(({ level }) => level === "error"),
    [{ level: "error", message, details: {} }],
  );
  platform.toolCalls.answer = refusing("stock-desk", NO_RIGHT);
  await assert.rejects(sdk.ask("Work."), refusal);
  // The other Agent is served as before.
  assert.deepEqual(await hosted.call({ agentId: "invoice-desk" }).result(), ANSWER);
  // Duale AI ended these registrations: it has nothing to hear of them.
  assert.deepEqual(platform.toolCalls.said("unregister"), []);
});

test("a right that is lost lets the running functions end, and nothing of them counts", async () => {
  const hosted = await start();
  // Its connection stays for this Agent, and still says what becomes of the other calls.
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }));
  const [short, long] = [held(), held()];
  const { served } = await serve(hosted, ({ sku }, context) => (sku === "short" ? short : long).run({ sku }, context));
  const calls = [hosted.call({ input: { sku: "short" } }), hosted.call({ input: { sku: "long" } })];
  await until(() => short.starts === 1 && long.starts === 1);
  assert.ok(long.leftMs() > 50_000);
  deny(hosted, "stock-desk", calls);
  // The host heard all of it: this came after.
  const other = hosted.call({ agentId: "invoice-desk" });
  assert.deepEqual(await other.result(), ANSWER);
  // They have the time that a stop gives, and know it.
  assert.deepEqual([short.reasons, long.reasons], [[], []]);
  assert.ok(long.leftMs() <= 1_000);
  // No new Task meanwhile: nobody would answer its calls.
  const [message] = messages(hosted.logged.filter(({ level }) => level === "error"));
  const asked = submitted(hosted);
  await assert.rejects(hosted.ask(OTHER_TASK), { name: "DualeAIAuthError", message, taskId: OTHER_TASK });
  assert.equal(submitted(hosted), asked);
  short.release(UNITS);
  await assert.rejects(served, DualeAIAuthError);
  assert.deepEqual(long.reasons, ["AbortError"]);
  await until(() => hosted.logged.filter(({ message }) => message.includes("for nothing")).length === 2);
  for (const call of calls) {
    const line = `s, for nothing: this host may no longer serve it. ${whose(call)}`;
    assert.ok(messages(hosted.logged).some((message) => message.endsWith(line)));
  }
  assert.deepEqual([calls.flatMap(({ results }) => results), short.reasons], [[], []]);
});

test("a host that is refused before the receipt of a result calls it for nothing only when it never left", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { platform } = hosted;
  const { toolCalls } = platform;
  const last = held();
  let ended = 0;
  const { served } = await serve(hosted, (input, context) => {
    if (input.sku === "last") return last.run(input, context);
    ended += 1;
    return "x".repeat(50_000);
  });
  toolCalls.lose("receipt", 5);
  // The sixth result waits for this answer.
  toolCalls.lose("heartbeat", 2);
  const calls = Array.from({ length: 7 }, (_, index) => hosted.call({ input: { sku: index < 6 ? "sku-1" : "last" } }));
  await until(() => ended === 6 && last.starts === 1 && toolCalls.said("heartbeat").length === 2);
  const isOver = Promise.withResolvers<undefined>();
  platform.intercept(async ({ url }) => {
    await isOver.promise;
    return url.includes("platform-token") ? refused(401, "AUTHENTICATION_FAILED", "Revoked") : undefined;
  });
  platform.revoke();
  toolCalls.cut();
  await until(() => cuts(hosted).length === 1);
  last.release(UNITS);
  await turn();
  isOver.resolve(undefined);
  await assert.rejects(served, DualeAIAuthError);
  assert.equal(toolCalls.said("result").length, 5);
  const [unknown, nothing] = [
    ", and Duale AI did not say whether its answer counted.",
    ", for nothing: this host may no longer serve it.",
  ];
  const texts = [unknown, unknown, unknown, unknown, unknown, nothing, nothing];
  assert.deepEqual(
    warnings(hosted).map((line) => line.replace(/\d+\.\d s/, "… s")),
    calls.map((call, index) => `"lookup_stock" ended after … s${texts[index]} ${whose(call)}`),
  );
});

test("a call that waits for a slot never starts once the right is lost", async () => {
  const hosted = await start();
  // Its connection stays for this Agent, and still says what becomes of the other calls.
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }));
  const sdk = hosted.another({ maxConcurrentTools: 1 });
  const one = held();
  sdk.tool(LOOKUP, one.run);
  await sdk.ask("Work.", { taskId: TASK });
  const calls = [hosted.call(), hosted.call()];
  await until(() => one.starts === 1 && calls.every(({ isConfirmed }) => isConfirmed));
  deny(hosted, "stock-desk", calls);
  // The host heard all of it: this came after, and no slot is free.
  await hosted.call({ agentId: "invoice-desk" }).result();
  assert.deepEqual(one.reasons, []);
  one.release(UNITS);
  await until(() => warnings(hosted).length > 0);
  await sdk.close();
  assert.equal(one.starts, 1);
});

test("a function that outlives its right and its time limit is told once, when it ends", async () => {
  const hosted = await start({ host: { stopMs: 50, muteMs: 50 } });
  const [deaf, other] = [held(true), held(true)];
  const { served } = await serve(hosted, deaf.run);
  await serve(hosted, other.run, hosted.another({ agentId: "invoice-desk" }));
  const call = hosted.call({ limitMs: 300 });
  hosted.call({ agentId: "invoice-desk", limitMs: 300 });
  await until(() => deaf.starts === 1 && other.starts === 1);
  deny(hosted, "stock-desk", [call]);
  await assert.rejects(served, DualeAIAuthError);
  // Both calls have the same time limit: a line about the first one would come before this one.
  await until(() => warnings(hosted).length > 0);
  assert.match(warnings(hosted).join("\n"), /^"lookup_stock" gave no answer in 0\.3 s, and still runs.+$/);
  deaf.release(UNITS);
  await until(() => warnings(hosted).length > 1);
  const line = warnings(hosted)[1] ?? "";
  assert.match(line, /^"lookup_stock" ended after \d\.\d s, for nothing: this host may no longer serve it\. /);
  assert.ok(line.endsWith(whose(call)));
  other.release(UNITS);
});

test("Tools that are too large for one message are refused with their size", async () => {
  const hosted = await start();
  declareLarge(hosted.sdk, 300);
  await assert.rejects(hosted.ask(), (error) => {
    assert.ok(error instanceof ConfigurationError);
    const text =
      /^These Tools take 4,[\d,]+ bytes, and Duale AI takes at most 4,194,304: shorten their descriptions and their inputs, or declare fewer Tools\.$/;
    assert.match(error.message, text);
    return true;
  });
  assert.deepEqual(hosted.platform.received, []);
});

test("the first message of a connection stays small, whatever is declared", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  const all = ["stock-desk", "invoice-desk", "contract-desk"].map((agentId) => {
    const sdk = hosted.another({ agentId });
    declareLarge(sdk, 3);
    return sdk.serveTools();
  });
  await until(() => registered(hosted) === all.length);
  const [hello] = toolCalls.said("hello");
  assert.equal(hello?.registrations.length, 1);
  assert.equal(toolCalls.said("register").length, 2);
  assert.ok(toolCalls.log.every(({ message }) => message.type !== "part"));
  toolCalls.cut();
  await until(() => toolCalls.opened === 2 && registered(hosted) === all.length);
  assert.equal(toolCalls.said("register").length, 2);
});

test("Tools that Duale AI no longer knows leave whole, but never in the first message of a connection", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, units);
  for (const taskId of [TASK, OTHER_TASK]) await hosted.ask(taskId);
  toolCalls.answer = (message, link) => {
    if (message.type === "hello") {
      return message.registrations.map(({ registration }) => ({ type: "registered", registration, tools_id: null }));
    }
    // The second connection is cut before Duale AI names them again.
    return message.type === "register" && link.number === 2 ? [] : usualAnswers(message, link);
  };
  const tools = (link: number, type: string): (number | undefined)[] =>
    toolCalls.log.flatMap(({ link: number, message }) =>
      number === link && message.type === type && "registrations" in message
        ? message.registrations.map((one) => one.tools?.length)
        : [],
    );
  toolCalls.cut();
  await until(() => tools(2, "register").length === 2);
  toolCalls.cut();
  await until(() => tools(3, "register").length === 2);
  // One message for all the Tasks: with the Tools of each one, it could be too large.
  assert.deepEqual([tools(2, "hello"), tools(3, "hello")], [Array(2).fill(undefined), Array(2).fill(undefined)]);
  assert.deepEqual([tools(2, "register")[0], tools(3, "register")[0]], [1, 1]);
  assert.deepEqual(await hosted.call().result(), ANSWER);
});

test("many Tasks at once send their Tools whole only until Duale AI names them", LONG, async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }));
  declareLarge(hosted.sdk, 2);
  await Promise.all(Array.from({ length: 50 }, (_, index) => hosted.ask(`${TASK}-${index}`)));
  assert.equal(registered(hosted), 51);
  const whole = toolCalls.said("register").filter(({ registrations: [one] }) => one.tools !== undefined);
  // The first ones, and the 240 KiB that leave before the answer to one heartbeat.
  assert.ok(whole.length < 20, `${whole.length} times`);
});

test("the Tools of a Task that ended take no memory", LONG, async () => {
  const hosted = await start({ host: { lingerMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  /** What is held, in MiB. */
  const used = (): number => {
    collect();
    return process.memoryUsage().heapUsed / 2 ** 20;
  };
  let before = 0;
  for (let index = 0; index < 50; index += 1) {
    // Each Task has the Tools of the last one, and one more: 0.7 MiB at the end, and 18 MiB for all of them.
    declareLarge(hosted.sdk, 1, index);
    const taskId = `${TASK}-${index}`;
    await hosted.ask(taskId);
    hosted.end(taskId);
    await until(() => registered(hosted) === 0);
    toolCalls.log.length = 0;
    if (index === 0) before = used();
  }
  const more = used() - before;
  assert.ok(more < 10, `${more} MiB more`);
});

test("a call takes no memory once it has its receipt, nor once its Task ended without one", LONG, async () => {
  const hosted = await start({ host: { receiptsMs: 20 } });
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, ({ sku }) => sku);
  /** What is held, in MiB. */
  const used = (): number => {
    collect();
    const { heapUsed, arrayBuffers } = process.memoryUsage();
    return (heapUsed + arrayBuffers) / 2 ** 20;
  };
  /** Twenty calls of 1 MB in a row leave nothing. */
  const leavesNothing = async (taskOf: (index: number) => string, end: (taskId: string) => void): Promise<void> => {
    let before = 0;
    for (let index = 0; index < 20; index += 1) {
      const taskId = taskOf(index);
      await hosted.ask(taskId);
      await hosted.call({ taskId, input: { sku: `${index}`.padEnd(1_000_000, "x") } }).result();
      end(taskId);
      toolCalls.log.length = 0;
      if (index === 0) before = used();
    }
    // A Task that ended waits a moment for its receipts.
    await until(() => used() - before < 10);
  };
  await leavesNothing(
    () => TASK,
    () => undefined,
  );
  toolCalls.lose("receipt", Number.POSITIVE_INFINITY);
  await leavesNothing(
    (index) => `${TASK}-${index}`,
    (taskId) => {
      hosted.end(taskId);
    },
  );
});

test("new Tools do not wait behind a large result", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  await serve(hosted, () => "x".repeat(500_000));
  // The rest of this result waits for the answer.
  toolCalls.lose("heartbeat", 2);
  const call = hosted.call();
  await until(() => toolCalls.said("heartbeat").length === 2);
  const number = toolCalls.said("heartbeat")[1]?.number ?? 0;
  const [link] = toolCalls.links;
  // The answer to an earlier one does not count.
  link?.say({ type: "heartbeat", number: number - 1, open_circuits: [] });
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }));
  assert.deepEqual(call.results, []);
  link?.say({ type: "heartbeat", number, open_circuits: [] });
  assert.equal((await call.result())?.type, "success");
});

test("two SDKs of one Agent with one name for two functions send the Tools of each", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  const other = hosted.another();
  other.tool({ ...LOOKUP, description: "Return the units reserved." }, () => 0);
  await other.ask("Work.", { taskId: OTHER_TASK });
  assert.deepEqual(
    toolCalls.log.flatMap(({ message }) =>
      "registrations" in message ? message.registrations.map(({ tools }) => tools?.[0]?.tool.description) : [],
    ),
    [LOOKUP.description, "Return the units reserved."],
  );
});

test("two Agents with the same Tools each keep the name of their own set, and send no Tool again", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  // Duale AI names a set for one Agent, and knows it under no other one.
  toolCalls.answer = (message, link) =>
    message.type === "hello" || message.type === "register"
      ? message.registrations.map(({ registration, agent_id }) => ({
          type: "registered",
          registration,
          tools_id: `set of ${agent_id}`,
        }))
      : usualAnswers(message, link);
  await serve(hosted);
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }));
  // Both names came.
  await until(() => hosted.logged.length === 2);
  toolCalls.cut();
  await until(() => toolCalls.opened === 2 && registered(hosted) === 2);
  assert.deepEqual(
    toolCalls.said("hello")[1]?.registrations.map(({ agent_id, tools_id, tools }) => [agent_id, tools_id, tools]),
    [
      ["stock-desk", "set of stock-desk", undefined],
      ["invoice-desk", "set of invoice-desk", undefined],
    ],
  );
});

// Slots

test("a Task that ask() hands over gives this host all its calls: those above the slots wait here, the oldest first", async () => {
  const hosted = await start();
  const sdk = hosted.another({ maxConcurrentTools: 1 });
  const one = held();
  const order: string[] = [];
  sdk.tool(LOOKUP, (input: { sku: string }, context) => {
    order.push(input.sku);
    return one.run(input, context);
  });
  await sdk.ask("Work.", { taskId: TASK });
  const ask = (sku: string): ToolCall => hosted.call({ input: { sku } });
  const [calls, ended] = [["sku-1", "sku-2", "sku-3"].map(ask), ask("ended")];
  await until(() => [...calls, ended].every(({ isConfirmed }) => isConfirmed));
  ended.stop("task_ended");
  // The others still count: a run that the heartbeats no longer name goes to another host.
  const { toolCalls } = hosted.platform;
  const { length } = toolCalls.said("heartbeat");
  await until(() => toolCalls.said("heartbeat").length > length + 1);
  const named = toolCalls
    .said("heartbeat")
    .at(-1)
    ?.runs.map((run) => run.tool_call_id);
  assert.deepEqual(
    named,
    calls.map(({ id }) => id),
  );
  // The host reads this one after the stop.
  const late = hosted.call({ limitMs: 100 });
  await until(() => hosted.logged.length > 0);
  const waited = `"lookup_stock" waited 0.1 s for a free slot, and was not started: 1 call runs. ${whose(late)}`;
  assert.deepEqual(messages(hosted.logged), [waited]);
  assert.equal(one.starts, 1);
  one.release(UNITS);
  await Promise.all(calls.map((call) => call.result()));
  assert.deepEqual(order, ["sku-1", "sku-2", "sku-3"]);
  // The wait took its part of the minute.
  assert.ok(one.leftMs() < 59_950);
  assert.deepEqual([...late.results, ...ended.results], []);
});

test("the calls that wait for a slot start once the SDK with the fewest has left", async () => {
  const hosted = await start();
  const one = held();
  hosted.sdk.tool(LOOKUP, one.run);
  await hosted.ask();
  const small = hosted.another({ agentId: "invoice-desk", maxConcurrentTools: 1 });
  await serve(hosted, units, small);
  const calls = [hosted.call(), hosted.call()];
  await until(() => one.starts === 1 && calls.every(({ isConfirmed }) => isConfirmed));
  // No slot is free. The host reads this one after the last `start`.
  const late = await hosted.call({ agentId: "invoice-desk" }).result();
  assert.deepEqual(late, { type: "release", may_have_acted: false });
  await small.close();
  await until(() => one.starts === 2);
  one.release(UNITS);
});

test("an offer takes its slot without a word, also one for a Task alone", async () => {
  // No heartbeat is due for a minute.
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  const told = (): number[] => toolCalls.said("slots").map(({ offers_allowed }) => offers_allowed);
  const one = held();
  await serve(hosted, one.run, hosted.another({ agentId: "invoice-desk", maxConcurrentTools: 2 }));
  hosted.sdk.tool(LOOKUP, one.run);
  await hosted.ask();
  await until(() => allowed(hosted) === 2);
  const before = told();
  for (const [started, request] of [{ agentId: "invoice-desk" }, {}].entries()) {
    hosted.call(request);
    await until(() => one.starts === started + 1);
    // One offer more, and one free slot less: the number stays. What the host had to say left before this answer.
    toolCalls.links[0]?.say({ type: "heartbeat_request" });
    await until(() => toolCalls.said("heartbeat").length === started + 1);
    assert.deepEqual(told(), before);
  }
  one.release(UNITS);
  await until(() => allowed(hosted) === 4);
});

test("an offer that crosses the end of its Tools is given back, and costs no slot", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk", maxConcurrentTools: 2 }));
  const contracts = hosted.another({ agentId: "contract-desk" });
  await serve(hosted, units, contracts);
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  await until(() => allowed(hosted) === 2);
  const [link] = toolCalls.links;
  assert.ok(link !== undefined);
  /** What becomes of an offer that left before Duale AI heard of the end. */
  const crossing = async (agentId: string, end: () => unknown): Promise<unknown> => {
    const own = toolCalls.registrations.find(({ agent_id }) => agent_id === agentId);
    assert.ok(own !== undefined);
    end();
    await until(() => !link.registrations.has(own.registration));
    link.registrations.set(own.registration, own);
    return hosted.call({ agentId }).result();
  };
  const release = { type: "release", may_have_acted: false };
  const crossed = await crossing("stock-desk", () => {
    hosted.end();
  });
  assert.deepEqual(crossed, release);
  await until(() => allowed(hosted) === 3);
  assert.deepEqual(await crossing("contract-desk", () => contracts.close()), release);
  await until(() => allowed(hosted) === 4);
});

test("two SDKs with one token share the smallest number of slots, and no more calls run at once", async () => {
  const hosted = await start();
  const one = held();
  await serve(hosted, one.run, hosted.another({ agentId: "invoice-desk", maxConcurrentTools: 5 }));
  await until(() => allowed(hosted) === 5);
  const call = (): ToolCall => hosted.call({ agentId: "invoice-desk" });
  const running = [call(), call()];
  await until(() => one.starts === 2);
  const small = hosted.another({ agentId: "contract-desk", maxConcurrentTools: 2 });
  await serve(hosted, units, small);
  // The two offers that came, and no free slot.
  await until(() => allowed(hosted) === 2);
  // It left before Duale AI heard that: another host can take it.
  assert.deepEqual(await call().result(), { type: "release", may_have_acted: false });
  assert.equal(one.starts, 2);
  await small.close();
  await until(() => allowed(hosted) === 6);
  one.release(UNITS);
  assert.deepEqual(await Promise.all(running.map((started) => started.result())), [ANSWER, ANSWER]);
});

test("a function that ignores the end of its Task and its time limit is told, with the slots of its host", async () => {
  const hosted = await start({ host: { muteMs: 20 } });
  const stubborn = held(true);
  hosted.sdk.tool(LOOKUP, stubborn.run);
  await hosted.ask();
  const call = hosted.call({ limitMs: 100 });
  await until(() => stubborn.starts === 1);
  hosted.end();
  await until(() => warnings(hosted).length > 0);
  const line = `"lookup_stock" gave no answer in 0.1 s, and still runs: it keeps 1 of 100 slots. ${whose(call)}`;
  assert.deepEqual(warnings(hosted), [line]);
  stubborn.release(UNITS);
});

test("a start that comes after the SDK closes starts nothing", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  const one = held();
  await serve(hosted, one.run);
  toolCalls.lose("start");
  const call = hosted.call();
  await until(() => call.isConfirmed);
  const closing = hosted.sdk.close();
  toolCalls.links[0]?.say({ type: "start", tool_call_id: call.id, run: 1 });
  await closing;
  assert.deepEqual([call.results, one.starts], [[{ type: "release", may_have_acted: false }], 0]);
});

test("a function whose start comes after its time limit never runs", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  const one = held();
  await serve(hosted, one.run);
  const first = hosted.call();
  await until(() => one.starts === 1);
  toolCalls.lose("start");
  const late = hosted.call({ limitMs: 100 });
  await until(() => late.isConfirmed);
  await delay(110);
  toolCalls.links[0]?.say({ type: "start", tool_call_id: late.id, run: 1 });
  await until(() => warnings(hosted).length > 0);
  // It did not wait for a slot: 99 are free.
  const line = `"lookup_stock" was not started: its time limit of 0.1 s had passed. ${whose(late)}`;
  assert.deepEqual(warnings(hosted), [line]);
  one.release(UNITS);
  await first.result();
  assert.deepEqual([one.starts, late.results], [1, []]);
});

test("a function whose inputs take longer to check than its time limit never runs", async () => {
  const hosted = await start();
  let runs = 0;
  const inputSchema = LOOKUP.inputSchema.refine(() => {
    // It holds the thread, and with it the timer of the limit.
    const end = performance.now() + 110;
    while (performance.now() < end);
    return true;
  });
  hosted.sdk.tool({ ...LOOKUP, inputSchema }, () => {
    runs += 1;
    return UNITS;
  });
  void hosted.sdk.serveTools();
  await until(() => registered(hosted) === 1);
  const result = await hosted.call({ limitMs: 100 }).result();
  assert.deepEqual([result?.type, runs], ["error", 0]);
});

test("each heartbeat names what still counts, and a function that ignores its end keeps its slot, for nothing", async () => {
  for (const [reason, line] of [
    ["task_ended", /^"lookup_stock" ended after \d+\.\d s, for nothing: its Task had /],
    ["time_limit", /^"lookup_stock" gave no answer in 60 s, /],
  ] as const) {
    const hosted = await start();
    const { toolCalls } = hosted.platform;
    const stubborn = held(true);
    await serve(hosted, stubborn.run, hosted.another({ maxConcurrentTools: 1 }));
    /** Of a heartbeat that leaves from now on. */
    const named = async (): Promise<unknown> => {
      const { length } = toolCalls.said("heartbeat");
      await until(() => toolCalls.said("heartbeat").length > length + 1);
      return toolCalls.said("heartbeat").at(-1)?.runs;
    };
    const call = hosted.call();
    await until(() => stubborn.starts === 1);
    assert.deepEqual(await named(), [{ tool_call_id: call.id, run: 1 }]);
    call.stop(reason);
    await until(() => stubborn.reasons.length === 1);
    assert.deepEqual(await named(), [], reason);
    // The offer that came, and no free slot.
    assert.equal(allowed(hosted), 1, reason);
    stubborn.release(UNITS);
    await until(() => allowed(hosted) === 2);
    assert.match(warnings(hosted).join("\n"), line);

    // Duale AI can take a call back before it says to start: the slot is free for the next one.
    toolCalls.lose("start");
    const taken = hosted.call();
    await until(() => taken.isConfirmed);
    taken.stop("moved");
    assert.deepEqual(await hosted.call().result(), ANSWER);
    // Nor does a heartbeat name one whose result has its receipt.
    assert.deepEqual(await named(), []);
    // The value of the first one would have left before.
    assert.deepEqual([...call.results, ...taken.results], [], reason);
  }
});

// Cuts

test("a call runs once and answers until its receipt, whatever is lost on the way", async () => {
  for (const lost of ["start", "receipt", "nothing"] as const) {
    const hosted = await start();
    const { toolCalls } = hosted.platform;
    const one = held();
    await serve(hosted, one.run);
    if (lost !== "nothing") toolCalls.lose(lost);
    const call = hosted.call();
    await until(() => call.isConfirmed && (lost === "start" || one.starts === 1));
    // It may only start once Duale AI has its confirmation.
    if (lost === "start") assert.equal(one.starts, 0);
    // The one whose receipt gets lost ends before the cut, the others after it.
    if (lost === "receipt") {
      one.release(UNITS);
      await call.result();
    }
    toolCalls.cut();
    await until(() => toolCalls.said("hello").length === 2 && one.starts === 1);
    assert.deepEqual(toolCalls.said("hello")[1]?.runs, [{ tool_call_id: call.id, run: 1 }], lost);
    // The host answers this once it has heard the `start` that came again.
    const { length } = toolCalls.said("heartbeat");
    toolCalls.links[0]?.say({ type: "heartbeat_request" });
    await until(() => toolCalls.said("heartbeat").length > length);
    one.release(UNITS);
    await until(() => messages(hosted.logged).some((message) => message.startsWith('"lookup_stock" answered in ')));
    assert.equal(one.starts, 1, lost);
    assert.deepEqual(call.results, lost === "receipt" ? [ANSWER, ANSWER] : [ANSWER], lost);
    // A second connection is no event for a person.
    assert.deepEqual(
      hosted.logged.filter(({ level }) => level !== "info"),
      [],
      lost,
    );
  }
});

test("a host that was cut comes back at once for whoever waits, and later when nobody does", LONG, async () => {
  const cut = async ({ platform }: Hosted): Promise<number> => {
    const from = performance.now();
    platform.toolCalls.cut();
    await until(() => platform.toolCalls.opened === 2);
    return performance.now() - from;
  };
  const idle = await start({ host: { backIdleMs: [300, 300] } });
  await serve(idle);
  // A timer can be a millisecond early.
  assert.ok((await cut(idle)) >= 299);

  const later = { host: { backIdleMs: [60_000, 60_000] } } as const;
  const running = await start(later);
  const one = held();
  await serve(running, one.run);
  running.call();
  await until(() => one.starts === 1);
  await cut(running);

  const waiting = await start(later);
  await serve(waiting);
  waiting.platform.toolCalls.lose("registered");
  await serve(waiting, units, waiting.another({ agentId: "invoice-desk" }));
  await cut(waiting);

  const late = await start(later);
  await serve(late);
  late.platform.toolCalls.cut();
  await until(() => cuts(late).length === 1);
  await serve(late, units, late.another({ agentId: "invoice-desk" }));
});

test("a result that comes while nothing is connected leaves with the next connection", async () => {
  const hosted = await start();
  const { platform } = hosted;
  const one = held();
  await serve(hosted, one.run);
  const call = hosted.call();
  await until(() => one.starts === 1);
  const openings = answerOpenings(hosted, { cut: true });
  platform.toolCalls.cut();
  one.release(UNITS);
  await until(() => openings.count() > 3);
  assert.deepEqual(call.results, []);
  openings.end();
  assert.deepEqual(await call.result(), ANSWER);
  // Until its receipt, Duale AI must know that this host has the run.
  assert.deepEqual(platform.toolCalls.said("hello").at(-1)?.runs, [{ tool_call_id: call.id, run: 1 }]);
});

test("a connection that Duale AI replaces works until the next one is ready, and nobody notices", async () => {
  const hosted = await start({ host: { idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  const one = held();
  await serve(hosted, one.run);
  const call = hosted.call();
  await until(() => one.starts === 1);
  refuseOpenings(hosted, 1);
  toolCalls.close(null);
  await until(() => toolCalls.opened === 2 && toolCalls.links.length === 1);
  assert.deepEqual(
    toolCalls.log.flatMap(({ link, message }) => (/opened|ended/.test(message.type) ? [[link, message]] : [])),
    [
      [1, { type: "opened" }],
      [2, { type: "opened" }],
      [1, { type: "ended", code: 1000 }],
    ],
  );
  // The call still runs.
  const { length } = toolCalls.said("heartbeat");
  await until(() => toolCalls.said("heartbeat").length > length);
  one.release(UNITS);
  assert.deepEqual(await call.result(), ANSWER);
  assert.equal(one.starts, 1);
  assert.deepEqual(
    [...hosted.logged, ...hosted.debugged].filter(({ level }) => level !== "info"),
    [],
  );
});

test("a large result leaves in pieces of 60 KiB, with a heartbeat after every second one", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  // Four bytes each, and one before them: a piece ends inside a character.
  const text = `x${"\u{1f4e6}".repeat(100_000)}`;
  await serve(hosted, ({ sku }) => sku);
  assert.deepEqual(await hosted.call({ input: { sku: text } }).result(), { type: "success", output: text });
  // How many slots are free can be said at any moment.
  const sent = toolCalls.log.map(({ message }) => message.type).filter((type) => type !== "slots");
  const pieces = sent.slice(sent.indexOf("part"), sent.lastIndexOf("result") + 1);
  const two = ["part", "part", "heartbeat"];
  assert.deepEqual(pieces, [...two, ...two, ...two, "part", "result"]);
});

test("a message of up to 60 KiB travels whole, and a longer one in pieces that a shorter one ends, both ways", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  await serve(hosted, ({ sku }) => {
    // As long as its call.
    const { byteLength } = Buffer.from(JSON.stringify(offer(sku)));
    return "x".repeat(byteLength - JSON.stringify(result("")).length);
  });
  const run = { tool_call_id: "0f".repeat(32), run: 1 };
  const result = (output: string) => ({ type: "result", ...run, result: { type: "success", output } });
  const offer = (sku: string) => ({
    type: "offer",
    ...run,
    registration: toolCalls.registrations[0]?.registration,
    task_id: TASK,
    tool_name: LOOKUP.name,
    input: { sku },
    remaining_ms: 60_000,
    started_by: { id: "user:1" },
    corrected_by: [],
  });
  for (const [size, pieces] of [
    [61_440, 0],
    [61_441, 2],
    // The last one is empty.
    [122_880, 3],
  ] as const) {
    toolCalls.log.length = 0;
    toolCalls.links[0]?.write(offer("x".repeat(size - JSON.stringify(offer("")).length)));
    await until(() => toolCalls.said("result").length === 1);
    assert.equal(JSON.stringify(toolCalls.said("result")[0]).length, size);
    assert.equal(toolCalls.log.filter(({ message }) => message.type === "part").length, pieces, `${size} bytes`);
  }
});

test("small results leave in turn, with a heartbeat as often as in a large one", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  await serve(hosted, () => "x".repeat(50_000));
  for (let count = 0; count < 10; count += 1) hosted.call();
  await until(() => toolCalls.said("result").length === 10);
  const sent = toolCalls.log.map(({ message }) => message.type).filter((type) => /result|heartbeat/.test(type));
  // After 120 KiB, then after 240 KiB, and so on.
  const five = ["result", "result", "result", "heartbeat", "result", "result", "heartbeat"];
  assert.deepEqual(sent, [...five, ...five]);
});

test("a result whose Task ended while it waited for its turn never leaves, and the next one does", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  let runs = 0;
  await serve(hosted, ({ sku }) => {
    runs += 1;
    return sku === "large" ? "x".repeat(500_000) : UNITS;
  });
  // The rest of this result waits for the answer, and what comes after it waits too.
  toolCalls.lose("heartbeat", 2);
  const large = hosted.call({ input: { sku: "large" } });
  await until(() => toolCalls.said("heartbeat").length === 2);
  const ended = hosted.call();
  await until(() => runs === 2);
  ended.stop("task_ended");
  toolCalls.links[0]?.say({
    type: "heartbeat",
    number: toolCalls.said("heartbeat")[1]?.number ?? 0,
    open_circuits: [],
  });
  await large.result();
  assert.deepEqual(await hosted.call().result(), ANSWER);
  assert.deepEqual(ended.results, []);
});

test("Tools that are given up while they wait for their turn stay with nobody", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  await serve(hosted, () => "x".repeat(500_000));
  // The rest of this result waits for the answer, and what comes after it waits too.
  toolCalls.lose("heartbeat", 2);
  const call = hosted.call();
  await until(() => toolCalls.said("heartbeat").length === 2);
  const other = hosted.another({ agentId: "invoice-desk" });
  declareLarge(other, 5);
  // This call reads the trusted roots, which `serveTools()` then has at once.
  await assert.rejects(other.libraries.list(), DualeAIError);
  const served = other.serveTools();
  await turn();
  await other.close();
  await served;
  const [link] = toolCalls.links;
  link?.say({ type: "heartbeat", number: toolCalls.said("heartbeat")[1]?.number ?? 0, open_circuits: [] });
  await call.result();
  await until(() => toolCalls.said("unregister").length === 1);
  const kinds = toolCalls.log.map(({ message }) => message.type).filter((type) => type.endsWith("register"));
  assert.deepEqual([kinds, registered(hosted)], [["register", "unregister"], 1]);
});

test("a host that leaves while a large result waits says first that its functions left", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000, receiptsMs: 50 } });
  const { toolCalls } = hosted.platform;
  await serve(hosted, () => "x".repeat(500_000));
  // The rest of this result waits for the answer, and what comes after it waits too.
  toolCalls.lose("heartbeat", 2);
  const call = hosted.call();
  await until(() => toolCalls.said("heartbeat").length === 2);
  const other = hosted.another({ agentId: "invoice-desk" });
  declareLarge(other, 5);
  // This call reads the trusted roots, which `serveTools()` then has at once.
  await assert.rejects(other.libraries.list(), DualeAIError);
  void other.serveTools();
  await turn();
  await other.close();
  await hosted.sdk.close();
  await until(() => toolCalls.links.length === 0);
  const kinds = toolCalls.log.map(({ message }) => message.type).filter((type) => type !== "slots");
  assert.deepEqual(kinds.slice(kinds.lastIndexOf("heartbeat") + 1), ["unregister", "unregister", "ended"]);
  assert.deepEqual(call.results, []);
});

test("a heartbeat that names many calls never breaks a large result in two", LONG, async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  const { run, release } = held();
  const sdk = hosted.another({ maxConcurrentTools: 1_000 });
  sdk.tool({ ...LOOKUP, name: "wait" }, run);
  sdk.tool(LOOKUP, () => "x".repeat(500_000));
  void sdk.serveTools();
  await until(() => registered(hosted) === 1);
  // The rest of this result waits for the answer.
  toolCalls.lose("heartbeat", 2);
  const large = hosted.call();
  await until(() => toolCalls.said("heartbeat").length === 2);
  // Each one takes some 90 bytes of the next heartbeat, which then travels in two pieces.
  for (let count = 0; count < 800; count += 1) hosted.call({ tool: "wait" });
  await until(() => toolCalls.said("confirm").length === 801);
  const [link] = toolCalls.links;
  link?.say({ type: "heartbeat_request" });
  // The host read the request before this offer.
  const late = hosted.call({ tool: "wait" });
  await until(() => late.isConfirmed);
  link?.say({ type: "heartbeat", number: toolCalls.said("heartbeat")[1]?.number ?? 0, open_circuits: [] });
  const result = await large.result();
  assert.ok(result?.type === "success");
  assert.equal(result.output.length, 500_000);
  await until(() => toolCalls.said("heartbeat").length === 3);
  assert.equal(toolCalls.opened, 1);
  // The first message of the next connection names them all too, and no other one comes before it.
  toolCalls.cut();
  await until(() => toolCalls.said("hello").length === 2);
  release("done");
  await until(() => toolCalls.said("result").length === 802);
  assert.equal(toolCalls.opened, 2);
});

test("a heartbeat with the names of many calls brings no other one", LONG, async () => {
  // Only Duale AI asks for one.
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  const { run } = held();
  const sdk = hosted.another({ maxConcurrentTools: 2_000 });
  await serve(hosted, (input, context) => (input.sku === "last" ? UNITS : run(input, context)), sdk);
  // Their names take more than two pieces.
  for (let count = 0; count < 1_400; count += 1) hosted.call();
  await until(() => toolCalls.said("confirm").length === 1_400);
  toolCalls.links[0]?.say({ type: "heartbeat_request" });
  await until(() => toolCalls.said("heartbeat").length === 1);
  // This result leaves in turn, after all that the heartbeat brought.
  assert.deepEqual(await hosted.call({ input: { sku: "last" } }).result(), ANSWER);
  assert.equal(toolCalls.said("heartbeat").length, 1);
});

/** Of a turn that a busy machine makes long, no more than 50 ms count. */
async function comesWithin(ms: number, what: () => boolean): Promise<void> {
  let [spent, last] = [0, performance.now()];
  await until(() => {
    const now = performance.now();
    [spent, last] = [spent + Math.min(now - last, 50), now];
    return what();
  });
  assert.ok(spent < ms, `${Math.round(spent)} ms: ${String(what)}`);
}

test("with the waits of a customer, a host is never silent for longer than Duale AI allows", LONG, async () => {
  // Those that keep it silent, ten times shorter: so are the limits below.
  const { idleMs, busyMs, muteMs, backBusyMs, triesMs, spreadMs } = TIMING.host;
  const [from, to] = backBusyMs;
  const silences = { idleMs: idleMs / 10, busyMs: busyMs / 10, muteMs: muteMs / 10, spreadMs: spreadMs / 10 };
  const back = { backBusyMs: [from / 10, to / 10], triesMs: triesMs.map((ms) => ms / 10) } as const;
  // Its Tools are taken by then, and stay.
  const hosted = await start({ host: { ...TIMING.host, ...silences, ...back, acceptMs: 1_500 } });
  const { toolCalls } = hosted.platform;
  const beats = (): number => toolCalls.said("heartbeat").length;
  const one = held();
  await serve(hosted, one.run);
  // Duale AI ends the connection of a host after 30 s without a word. The first heartbeat can come sooner.
  await until(() => beats() === 1);
  await comesWithin(3_000, () => beats() === 2);
  // It gives the calls of a host that is silent for 10 s to another one.
  const call = hosted.call();
  await comesWithin(1_000, () => beats() === 3);
  await comesWithin(1_000, () => beats() === 4);
  // Its functions answer: one runs, and it never says that a slot is lost.
  assert.deepEqual(new Set(toolCalls.said("slots").map(({ offers_allowed }) => offers_allowed)), new Set([100]));
  toolCalls.cut();
  await comesWithin(1_000, () => toolCalls.opened === 2);
  // Whatever anybody on the way asks for, it tries again after 8 s. The rest is for the opening, on a slow machine.
  const busy: OuterAnswer = { status: 429, headers: { "retry-after": "60" } };
  const openings = answerOpenings(hosted, busy, busy);
  toolCalls.cut();
  // The WebSocket, and the request that asks why.
  await until(() => openings.count() === 2);
  await comesWithin(1_400, () => openings.count() === 3);
  openings.end();
  one.release(UNITS);
  assert.deepEqual(await call.result(), ANSWER);
});

test(
  "with the waits of a customer, a line that dies without a word is replaced before another host gets the calls",
  LONG,
  async () => {
    // Ten times shorter: so are the limits below.
    const { busyMs, deadMs, deadLargeMs, openMs, backBusyMs, triesMs } = TIMING.host;
    const [from, to] = backBusyMs;
    const waits = { busyMs: busyMs / 10, deadMs: deadMs / 10, deadLargeMs: deadLargeMs / 10, openMs: openMs / 10 };
    const back = { backBusyMs: [from / 10, to / 10], triesMs: triesMs.map((ms) => ms / 10) } as const;
    const hosted = await start({ host: { ...TIMING.host, ...waits, ...back } });
    const { toolCalls } = hosted.platform;
    const one = held();
    await serve(hosted, one.run);
    const call = hosted.call();
    await until(() => one.starts === 1);
    // Duale AI gives the calls of a host that is silent for 10 s to another one.
    toolCalls.links[0]?.hang();
    await comesWithin(1_000, () => toolCalls.opened === 2);
    assert.deepEqual(cuts(hosted), ["The connection to Duale AI was cut: no answer to a heartbeat."]);
    // So it does when nobody answers the next opening.
    const openings = answerOpenings(hosted, { frames: [], closes: false });
    toolCalls.cut();
    await until(() => openings.count() === 1);
    openings.end();
    await comesWithin(1_000, () => toolCalls.opened === 3);
    one.release(UNITS);
    assert.deepEqual(await call.result(), ANSWER);
  },
);

test("a host without an answer to its heartbeat opens another connection", async () => {
  const hosted = await start({ host: { deadMs: 100 } });
  const { toolCalls } = hosted.platform;
  await serve(hosted);
  toolCalls.lose("heartbeat", Number.POSITIVE_INFINITY);
  await until(() => toolCalls.opened === 2);
  toolCalls.answer = usualAnswers;
  await until(() => registered(hosted) === 1);
  assert.equal(cuts(hosted)[0], "The connection to Duale AI was cut: no answer to a heartbeat.");
});

test("a heartbeat that names many calls has the time of a large message", LONG, async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000, deadMs: 50 } });
  const { toolCalls } = hosted.platform;
  await serve(hosted, held().run, hosted.another({ maxConcurrentTools: 1_000 }));
  // Each one takes some 90 bytes of the heartbeat, which then travels in two pieces.
  for (let count = 0; count < 800; count += 1) hosted.call();
  await until(() => toolCalls.said("confirm").length === 800);
  toolCalls.lose("heartbeat");
  toolCalls.links[0]?.say({ type: "heartbeat_request" });
  await until(() => toolCalls.said("heartbeat").length === 1);
  await delay(200);
  assert.deepEqual([toolCalls.opened, cuts(hosted)], [1, []]);
});

test("a piece of a long message is a sign of life: the answer to a heartbeat can come behind it", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000, deadMs: 300 } });
  const { toolCalls } = hosted.platform;
  await serve(hosted);
  toolCalls.lose("heartbeat");
  const [link] = toolCalls.links;
  link?.say({ type: "heartbeat_request" });
  await until(() => toolCalls.said("heartbeat").length === 1);
  link?.send(new Uint8Array(61_440).fill(32));
  await delay(400);
  assert.deepEqual([toolCalls.opened, cuts(hosted)], [1, []]);
});

test("Duale AI can tell a goodbye from a cut, and the log says how a connection was cut", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  await serve(hosted);
  toolCalls.cut();
  await until(() => toolCalls.opened === 2 && registered(hosted) === 1);
  await hosted.sdk.close();
  await until(() => toolCalls.links.length === 0);
  assert.deepEqual(
    toolCalls.log.flatMap(({ message }) => (message.type === "ended" ? message.code : [])),
    [1006, 1000],
  );
  assert.deepEqual(cuts(hosted), ["The connection to Duale AI was cut: WebSocket code 1006."]);
});

// Another host has the call

test("a value that comes after another host got the call still leaves, and its receipt says whether it counted", async () => {
  for (const [refusal, end] of [
    [null, /^"lookup_stock" answered in \d+\.\d s\. /],
    ["answered", /^"lookup_stock" ended after \d+\.\d s, for nothing: another run gave its answer first\. /],
    // It can have counted, and be forgotten since.
    ["unknown", /^"lookup_stock" ended after \d+\.\d s, and Duale AI did not say whether its answer counted\. /],
  ] as const) {
    const hosted = await start();
    hosted.platform.toolCalls.answer = (message, link) =>
      message.type === "result" ? [receipt(message, refusal)] : usualAnswers(message, link);
    const one = held(true);
    await serve(hosted, one.run);
    const call = hosted.call({ run: 2 });
    await until(() => one.starts === 1);
    call.stop("moved");
    await until(() => one.reasons.length === 1);
    one.release(UNITS);
    const lines = (): string[] => messages(hosted.logged).filter((message) => message.endsWith(whose(call)));
    await until(() => lines().length === 2);
    assert.deepEqual(call.results, [ANSWER]);
    assert.equal(lines()[0], `"lookup_stock" starts again, run 2. ${whose(call)}`);
    assert.match(lines()[1] ?? "", end);
  }
});

test("a value leaves again after a cut only while it can still count", async () => {
  for (const [event, results] of [
    ["moved", [ANSWER, ANSWER]],
    ["task_ended", [ANSWER]],
    ["receipt", [ANSWER]],
  ] as const) {
    const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
    const { toolCalls } = hosted.platform;
    if (event !== "receipt") toolCalls.lose("receipt");
    await serve(hosted);
    const call = hosted.call();
    await call.result();
    if (event !== "receipt") call.stop(event);
    // The host read it before this.
    toolCalls.links[0]?.say({ type: "heartbeat_request" });
    await until(() => toolCalls.said("heartbeat").length === 1);
    toolCalls.cut();
    await until(() => registered(hosted) === 1);
    // It leaves after whatever the host had to say again.
    await hosted.call().result();
    assert.deepEqual(call.results, results, event);
  }
});

test("a call that comes back to its host has two runs there, and the end of the first one is not the end of the second", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  const [first, second] = [held(true), held()];
  const order = [first, second];
  await serve(hosted, (input, context) => order.shift()?.run(input, context));
  const call = hosted.call();
  await until(() => first.starts === 1);
  call.stop("moved");
  const again = hosted.call({ id: call.id, run: 2 });
  await until(() => second.starts === 1);
  first.release(UNITS);
  assert.deepEqual(await call.result(), ANSWER);
  const { length } = toolCalls.said("heartbeat");
  await until(() => toolCalls.said("heartbeat").length > length + 1);
  assert.deepEqual(toolCalls.said("heartbeat").at(-1)?.runs, [{ tool_call_id: call.id, run: 2 }]);
  second.release(UNITS);
  assert.deepEqual(await again.result(), ANSWER);
});

test("the failure of a host that lost the call never leaves", async () => {
  const hosted = await start();
  const one = held();
  await serve(hosted, one.run);
  const call = hosted.call();
  await until(() => one.starts === 1);
  // The abort makes the function fail.
  call.stop("moved");
  await until(() => messages(hosted.logged).some((line) => line.includes("for nothing: another host has the call. ")));
  // The next one would leave after it.
  await hosted.call().result();
  assert.deepEqual(call.results, []);
});

// What breaks

/**
 * `answer` in the place of Duale AI, for each WebSocket. With `question`, also for the request that asks why: it reads the
 * key of the service.
 */
function answerOpenings({ platform }: Hosted, answer: OuterAnswer, question?: OuterAnswer) {
  let [isOn, count] = [true, 0];
  platform.intercept(({ method, url, headers }) => {
    if (!isOn || method !== "GET" || !url.endsWith("/http-bridge/v1/hpke")) return undefined;
    const given = headers["upgrade"] === undefined ? question : answer;
    if (given !== undefined) count += 1;
    return given;
  });
  return {
    end: () => (isOn = false),
    /** How many answers it gave. */
    count: () => count,
  };
}

/** Refuses the next WebSockets. */
function refuseOpenings({ platform }: Hosted, count: number): void {
  let left = count;
  platform.intercept(({ url, headers }) => {
    if (!url.endsWith("/http-bridge/v1/hpke") || headers["upgrade"] === undefined || left === 0) return undefined;
    left -= 1;
    return { status: 503 };
  });
}

test(
  "serveTools() goes on through whatever stands in the way, says it once, and says when it is over",
  LONG,
  async () => {
    const nothing: OuterAnswer = { cut: true };
    const cases: [string, OuterAnswer, RegExp][] = [
      ["a service that restarts", { status: 503 }, /^Duale AI could not answer \(HTTP 503\)\. /],
      ["a gateway without a service", { status: 502 }, /^Duale AI could not answer \(HTTP 502\)\. /],
      // The limit of the edge for one address: its body is in no form of ours.
      [
        "too many requests",
        { status: 429, body: '{"error": "rate_limited"}' },
        /^Duale AI received too many requests at once/,
      ],
      [
        "a refusal on the way",
        { status: 403, body: "<html>" },
        /^The request was refused before Duale AI could read it \(HTTP 403\)\. /,
      ],
      ["no answer", nothing, /^Duale AI cannot be reached at https:\/\/platform\.test: /],
    ];
    const hosted = await start();
    const { served } = await serve(hosted);
    for (const [what, answer, text] of cases) {
      await until(() => hosted.logged.length === 1);
      const openings = answerOpenings(hosted, answer, answer);
      hosted.platform.toolCalls.cut();
      await until(() => hosted.logged.length > 1);
      // However many tries follow.
      const before = openings.count();
      await until(() => openings.count() > before + 3);
      const lines = hosted.logged.splice(0).slice(1);
      assert.deepEqual(
        lines.map(({ level }) => level),
        ["warn"],
        what,
      );
      assert.match(lines[0]?.message ?? "", text, what);
      assert.ok(lines[0]?.message.endsWith(" Trying again."), what);
      openings.end();
      await until(() => registered(hosted) === 1);
      await until(() => hosted.logged.length === 1);
      assert.match(hosted.logged.pop()?.message ?? "", /^Duale AI answers again, after \d+ s\.$/, what);
      // Its line is the first one of the next case.
      assert.deepEqual(await hosted.call().result(), ANSWER, what);
    }
    await hosted.sdk.close();
    await served;
  },
);

const OWN_WAIT = { triesMs: [300], spreadMs: 0 };
/** Only what Duale AI asks for makes this one wait for a second. */
const ASKED_WAIT = { triesMs: [1, 1_000], spreadMs: 0 };

test("a host comes back no sooner than it must, however long its connection lived", LONG, async () => {
  for (const [host, life, least, more] of [
    [OWN_WAIT, 300, 300, {}],
    [ASKED_WAIT, 0, 1_000, { retry_after_seconds: 1 }],
  ] as const) {
    const hosted = await start({ host });
    const { toolCalls } = hosted.platform;
    await serve(hosted);
    await delay(life);
    const from = performance.now();
    toolCalls.close({ ...problem(503, "SERVICE_UNAVAILABLE", "Duale AI cannot serve this Tool Host now."), ...more });
    await until(() => toolCalls.opened === 2);
    // A timer can be a millisecond early.
    assert.ok(performance.now() - from >= least - 1, JSON.stringify(more));
  }
});

test(
  "the edge of Duale AI can make a host wait too, and a word there that is no number changes nothing",
  LONG,
  async () => {
    for (const [host, least, word] of [
      [ASKED_WAIT, 1_000, "1"],
      [OWN_WAIT, 300, "Wed, 21 Oct 2037 07:28:00 GMT"],
    ] as const) {
      const hosted = await start({ host });
      await serve(hosted);
      // Outside the encryption: to a WebSocket, to the request that asks why, then to nobody.
      let count = 0;
      hosted.platform.intercept(({ url }) => {
        if (!url.endsWith("/http-bridge/v1/hpke")) return undefined;
        count += 1;
        return { status: 429, headers: { "retry-after": word }, body: "slow down" };
      });
      const from = performance.now();
      hosted.platform.toolCalls.cut();
      await until(() => count === 3);
      assert.ok(performance.now() - from >= least - 1, word);
    }
  },
);

test("an outage is told, wherever its tries end", async () => {
  const hosted = await start();
  const { platform } = hosted;
  await serve(hosted);
  await until(() => hosted.logged.length === 1);
  // First a WebSocket alone does not pass, which one more try would settle. Then nothing passes.
  let isDown = false;
  platform.intercept(({ headers }) => {
    if (isDown) return { cut: true };
    if (headers["upgrade"] !== undefined) return { status: 502 };
    // The request that asks why is the last one to pass.
    isDown = true;
    return undefined;
  });
  platform.toolCalls.cut();
  await until(() => hosted.logged.length === 2);
  assert.match(hosted.logged[1]?.message ?? "", /^Duale AI cannot be reached at .+ Trying again\.$/);
});

test("a connection that is cut before Duale AI answers is an outage: it is told, and each try waits longer", async () => {
  const hosted = await start({ host: { triesMs: [1, 1, 60, 120, 240], spreadMs: 0 } });
  const { toolCalls } = hosted.platform;
  await serve(hosted);
  await until(() => hosted.logged.length === 1);
  toolCalls.answer = (_message, link) => {
    link.cut();
    return [];
  };
  const { opened } = toolCalls;
  const from = performance.now();
  toolCalls.cut();
  await until(() => toolCalls.opened === opened + 5);
  // A timer can be a millisecond early.
  assert.ok(performance.now() - from >= 180);
  toolCalls.answer = usualAnswers;
  assert.deepEqual(warnings(hosted), [
    "Duale AI cannot be reached at https://platform.test: the connection was cut before an answer. Check this address, the network, and any proxy or firewall on the way. Trying again.",
  ]);
});

test("an outage that nobody waits for any more is over: the next one has its own line", async () => {
  const hosted = await start();
  const { platform, logged } = hosted;
  hosted.sdk.tool(LOOKUP, units);
  platform.intercept(() => ({ status: 503 }));
  /** What the log says until somebody gives up, after some tries at the latest. */
  const giveUp = async (): Promise<string[]> => {
    const [caller, reason] = [new AbortController(), new Error("the visitor left")];
    const left = assert.rejects(hosted.sdk.ask("Work.", { signal: caller.signal }), (error) => error === reason);
    const { length } = platform.outer;
    await until(() => logged.length > 0 || platform.outer.length > length + 10);
    caller.abort(reason);
    await left;
    return messages(logged.splice(0));
  };
  const line = "Duale AI could not answer (HTTP 503). Trying again.";
  assert.deepEqual(await giveUp(), [line]);
  // Nothing outside shows the end of the last try, and whoever comes before it is still in the same outage.
  let said: string[] = [];
  for (let pauseMs = 10; said.length === 0; pauseMs *= 2) {
    assert.ok(pauseMs < 5_000, "The outage never ended");
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    said = await giveUp();
  }
  assert.deepEqual(said, [line]);
});

test("a WebSocket that something on the way accepts is no connection, and the log says why", LONG, async () => {
  const blocked =
    "SDK Tools need a WebSocket connection to https://platform.test, and something on the way refuses it or never answers. Ordinary requests pass. Ask whoever runs the proxy or the firewall to let WebSocket connections pass to this address, or to leave it out of TLS inspection.";
  const foreign = 'The answer did not come from Duale AI. Check "endpoint", and any proxy or firewall on the way.';
  const cases: [OuterAnswer, string][] = [
    [{ frames: [], closes: true }, blocked],
    [{ frames: [], closes: false }, blocked],
    // Node and Bun refuse this one themselves.
    [{ frames: [], closes: false, isForeign: true }, blocked],
    [{ frames: ["good", "day"], closes: true }, foreign],
    // The word of the encryption for a service that cannot answer now.
    [{ frames: [], closes: 1011 }, "Duale AI could not answer (HTTP 503)."],
  ];
  for (const [answer, says] of cases) {
    const hosted = await start({ host: { openMs: 500, openLateMs: 500 } });
    const openings = answerOpenings(hosted, answer);
    hosted.sdk.tool(LOOKUP, units);
    hosted.sdk.serveTools().catch(() => undefined);
    await until(() => hosted.logged.length > 0);
    assert.deepEqual(messages(hosted.logged), [`${says} Trying again.`]);
    openings.end();
    await until(() => registered(hosted) === 1);
  }
});

test("a refusal of WebSockets alone is told once it is sure", LONG, async () => {
  const hosted = await start();
  const once = answerOpenings(hosted, { status: 403 });
  hosted.sdk.tool(LOOKUP, units);
  const served = hosted.sdk.serveTools();
  await until(() => once.count() > 3);
  assert.deepEqual(messages(hosted.logged), [
    "SDK Tools need a WebSocket connection to https://platform.test, and something on the way refuses it or never answers. Ordinary requests pass. Ask whoever runs the proxy or the firewall to let WebSocket connections pass to this address, or to leave it out of TLS inspection. Trying again.",
  ]);
  once.end();
  await until(() => registered(hosted) === 1);
  await hosted.sdk.close();
  await served;
});

test("an opening that Duale AI refuses is told in its words", async () => {
  const hosted = await start({ host: { triesMs: [100, 1] } });
  let openings = 0;
  hosted.platform.on("http-bridge", "GET", /tool-hosts$/, () => {
    openings += 1;
    return { status: 503, json: problem(503, "SERVICE_UNAVAILABLE", "Duale AI cannot serve this Tool Host now.") };
  });
  hosted.sdk.tool(LOOKUP, units);
  hosted.sdk.serveTools().catch(() => undefined);
  // At the first one: this host never worked.
  await until(() => hosted.logged.length > 0);
  assert.equal(openings, 1);
  await until(() => openings > 3);
  assert.deepEqual(messages(hosted.logged), [
    "Duale AI could not answer. Duale AI cannot serve this Tool Host now. Trying again.",
  ]);
});

test("one opening that fails while all is well is tried again in silence", async () => {
  const hosted = await start();
  refuseOpenings(hosted, 1);
  await serve(hosted);
  await until(() => hosted.logged.length > 0);
  assert.match(messages(hosted.logged)[0] ?? "", /^Serving 1 Tool of Agent stock-desk from /);
});

test("a host whose network is slow has more time to open its connection once its outage lasts", async () => {
  const hosted = await start({ host: { openMs: 200, openLateMs: 5_000 } });
  hosted.platform.intercept(async ({ headers }) => {
    if (headers["upgrade"] !== undefined) await new Promise((resolve) => setTimeout(resolve, 400));
    return undefined;
  });
  await serve(hosted);
});

test(
  "hosts that fail together do not come back together, after a cut or in an outage that lasts",
  LONG,
  async (t: TestContext) => {
    let chance = 0;
    t.mock.method(Math, "random", () => chance);
    for (const [host, refusals] of [
      [{ backIdleMs: [0, 60_000] }, 0],
      [{ lasting: 1, spreadMs: 60_000 }, 1],
    ] as const) {
      chance = 0;
      const hosted = await start({ host });
      const { toolCalls } = hosted.platform;
      await serve(hosted);
      /** From a cut to the next connection. */
      const awayMs = async (): Promise<number> => {
        const { opened } = toolCalls;
        refuseOpenings(hosted, refusals);
        const from = performance.now();
        toolCalls.cut();
        await until(() => toolCalls.opened > opened && registered(hosted) === 1);
        return performance.now() - from;
      };
      // A wait that is the same for every host would be a minute here, or nothing.
      await awayMs();
      chance = 0.005;
      const ms = await awayMs();
      assert.ok(ms > 299, `${ms} ms`);
    }
  },
);

test("a key or a credential that Duale AI no longer knows is replaced in silence", async () => {
  for (const forget of ["rotateKey", "revoke"] as const) {
    const hosted = await start();
    const { platform, logged } = hosted;
    await serve(hosted);
    await until(() => logged.length === 1);
    platform[forget]();
    platform.toolCalls.cut();
    await until(() => platform.toolCalls.opened === 2 && registered(hosted) === 1);
    assert.equal(logged.length, 1, forget);
    // The one that was cut, the one that Duale AI refuses, and one more with what it knows.
    assert.equal(platform.outer.filter(({ headers }) => headers["upgrade"] !== undefined).length, 3, forget);
  }
});

test("a key or a credential that never comes does not hold the later tries", LONG, async () => {
  for (const [method, path] of [
    ["GET", "/http-bridge/v1/hpke"],
    ["POST", "/profile/v1/raw/platform-token"],
  ] as const) {
    const hosted = await start({ host: { openMs: 100 } });
    let times = 0;
    hosted.platform.intercept((request) => {
      const { url, headers } = request;
      if (request.method !== method || !url.endsWith(path) || headers["upgrade"] !== undefined) return undefined;
      times += 1;
      return times === 1 ? new Promise(() => undefined) : undefined;
    });
    const served = serve(hosted);
    // The encryption itself waits 10 s for a key, and a call 60 s for a credential.
    await comesWithin(5_000, () => registered(hosted) === 1);
    await served;
    assert.equal(times, 2, path);
  }
});

test("a credential that never comes is an error that names the address, also for a try that did not ask for it", async () => {
  // The exchange of the first try ends during the second one, the last of this test.
  const hosted = await start({ host: { openMs: 100, triesMs: [1, 2_000], acceptMs: 1_000 } });
  hosted.platform.intercept(({ url }) => (url.endsWith("/platform-token") ? new Promise(() => undefined) : undefined));
  hosted.sdk.tool(LOOKUP, units);
  const message =
    "Duale AI cannot be reached at https://platform.test: no answer in 0.1 s. Check this address, the network, and any proxy or firewall on the way.";
  await assert.rejects(hosted.sdk.serveTools(), { name: "DualeAIConnectionError", message, retryable: true });
});

test("a key that no trusted root signed ends a host as it ends a request, at its start and while it runs", async () => {
  const hosted = await start();
  const { platform, sdk } = hosted;
  // No root of this file signed the keys of the platform.
  const trustedRootsFile = fileURLToPath(new URL("../resources/trusted_roots.pem", import.meta.url));
  const wary = hosted.another({ trustedRootsFile });
  const whyRefused = async (one: DualeAISDK): Promise<ConfigurationError> => {
    const error: unknown = await one.libraries.list().catch((caught: unknown) => caught);
    assert.ok(error instanceof ConfigurationError);
    return error;
  };
  /** Each SDK that shares a host can have the same roots in another file, so a host names none. */
  const saidByHost = ({ message }: Error, file: string): string =>
    message
      .replace(file, "the roots that the SDK trusts")
      .replace('give it to "trustedRootsFile"', "give it to the SDK");
  const refusal = await whyRefused(wary);
  assert.match(refusal.message, / is signed by none of .+trusted_roots\.pem .+ Your request was not sent\.$/);
  wary.tool(LOOKUP, units);
  for (const work of [() => wary.serveTools(), () => wary.ask("Work.", { taskId: TASK })]) {
    await assert.rejects(work, { name: "ConfigurationError", message: saidByHost(refusal, trustedRootsFile) });
  }
  assert.deepEqual([platform.toolCalls.opened, submitted(hosted)], [0, 0]);

  const { served } = await serve(hosted);
  // Something on the way gives a key of its own, once the service has a new one.
  const body = recordOf(EXPIRED.keyRecord);
  platform.rotateKey();
  platform.intercept(({ method, headers }) =>
    method === "GET" && headers["upgrade"] === undefined
      ? { status: 200, headers: { "content-type": "application/octet-stream" }, body }
      : undefined,
  );
  platform.toolCalls.cut();
  const message = saidByHost(await whyRefused(sdk), platform.trustedRootsFile);
  assert.match(message, / is signed by none of the roots that the SDK trusts \(.+ and give it to the SDK\. /);
  await assert.rejects(served, { name: "ConfigurationError", message });
  assert.equal(platform.toolCalls.opened, 1);
});

test("a credential that comes after the end of the key costs a host no try", async (t: TestContext) => {
  const hosted = await start();
  const { platform } = hosted;
  const keys = t.mock.method(HpkeEndpoint.prototype, "getKey").mock;
  const clock = Date.now.bind(Date);
  platform.intercept(async ({ url }) => {
    if (!url.endsWith("/platform-token")) return undefined;
    await keys.calls[0]?.result;
    // A key serves for one hour.
    t.mock.method(Date, "now", () => clock() + 2 * 3_600_000);
    return undefined;
  });
  await serve(hosted);
  assert.deepEqual([warnings(hosted), platform.toolCalls.opened], [[], 1]);
});

test("a token that no longer works ends serveTools(), and names the token by its end alone", async () => {
  const hosted = await start();
  const { platform } = hosted;
  const { served } = await serve(hosted);
  const isRefused = (error: unknown): boolean => {
    assert.ok(error instanceof DualeAIAuthError);
    assert.equal(
      error.message,
      `Duale AI at https://platform.test refuses the token that ends in ${platform.token.slice(-4)}: it was cut, has ended, was revoked, or belongs to a deleted account or another environment.`,
    );
    return true;
  };
  platform.toolCalls.close(problem(401, "AUTHENTICATION_FAILED", "Service token is not valid"));
  await assert.rejects(served, isRefused);

  // One that never worked.
  const other = hosted.another({ token: `dualeai_wrong-${platform.token.slice(-4)}`, agentId: "stock-desk" });
  other.tool(LOOKUP, units);
  await assert.rejects(other.serveTools(), isRefused);

  // One that is revoked while its host runs: the renewal of its credential says it first.
  await until(() => registered(hosted) === 0);
  const { served: later } = await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }));
  // Nor does the credential that Duale AI refused serve again: the same token has asked for another one.
  const asked = platform.outer.filter(({ headers }) => headers["authorization"] === `Bearer ${platform.token}`);
  assert.equal(asked.length, 2);
  platform.intercept(({ url }) =>
    url.includes("platform-token") ? refused(401, "AUTHENTICATION_FAILED", "Service token is not valid") : undefined,
  );
  platform.revoke();
  platform.toolCalls.cut();
  await assert.rejects(later, isRefused);
});

test("a problem of the whole connection ends what Duale AI never took, and tries again for the rest", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  await serve(hosted);
  toolCalls.lose("registered");
  const other = hosted.another({ agentId: "invoice-desk" });
  other.tool(LOOKUP, units);
  const refused = other.serveTools();
  await until(() => registered(hosted) === 2);
  toolCalls.close(problem(422, "VALIDATION_ERROR", "A message of the Tool Host is not valid."));
  await assert.rejects(refused, { name: "BusinessError", code: "VALIDATION_ERROR" });
  await until(() => registered(hosted) === 1);
  assert.deepEqual(await hosted.call().result(), ANSWER);
});

test("a clock that is wrong is the error, ahead and behind", async () => {
  for (const [skewMs, gap] of [
    // The date of an answer has no milliseconds.
    [60_000, /6[01] s ahead/],
    [-400_000, /(399|400) s behind/],
  ] as const) {
    const hosted = await start();
    hosted.platform.clockSkew(skewMs);
    hosted.sdk.tool(LOOKUP, units);
    await assert.rejects(hosted.sdk.serveTools(), (error) => {
      assert.ok(error instanceof DualeAIConnectionError);
      const text =
        "The clock of this machine is wrong, …: Duale AI refuses its encrypted requests. Set it, then try again.";
      assert.equal(error.message.replace(gap, "…"), text);
      return true;
    });
  }
  // A host that worked waits until the clock is right again.
  const hosted = await start();
  await serve(hosted);
  hosted.platform.clockSkew(60_000);
  hosted.platform.toolCalls.cut();
  await until(() => warnings(hosted).length > 0);
  assert.match(warnings(hosted)[0] ?? "", /^The clock of this machine is wrong, .+ Trying again\.$/);
  hosted.platform.clockSkew(0);
  await until(() => registered(hosted) === 1);
});

test("Tools that Duale AI does not take in time are an error that says why, and no Task starts", async () => {
  const silence =
    "Duale AI cannot be reached at https://platform.test: no answer in 0.5 s. Check this address, the network, and any proxy or firewall on the way.";
  for (const [answer, message] of [
    [undefined, silence],
    [{ status: 503 }, "Duale AI could not answer (HTTP 503)."],
  ] as const) {
    // The documentation of `ask()` says 30 seconds: sixty times less here.
    const hosted = await start({ host: { acceptMs: TIMING.host.acceptMs / 60 } });
    hosted.platform.toolCalls.answer = () => [];
    hosted.platform.intercept(() => answer);
    hosted.sdk.tool(LOOKUP, units);
    await assert.rejects(hosted.ask(), { name: "DualeAIConnectionError", message, retryable: true, taskId: TASK });
    assert.deepEqual(hosted.platform.received, []);
  }
});

test("Tools that Duale AI takes too late stay with nobody", async () => {
  const hosted = await start({ host: { acceptMs: 500 } });
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }));
  hosted.platform.toolCalls.lose("registered");
  hosted.sdk.tool(LOOKUP, units);
  await assert.rejects(hosted.ask(), DualeAIConnectionError);
  await until(() => registered(hosted) === 1);
});

test("ask() gives up on its Tools when its caller does", async () => {
  const hosted = await start();
  hosted.platform.toolCalls.answer = () => [];
  hosted.sdk.tool(LOOKUP, units);
  // It stays what it is, also when it is an error of the SDK.
  const [caller, reason] = [new AbortController(), new DualeAIError("Another Task failed.", {})];
  const asked = hosted.sdk.ask("Work.", { signal: caller.signal });
  await until(() => hosted.platform.toolCalls.opened === 1);
  caller.abort(reason);
  await assert.rejects(asked, (error) => error === reason);
  // One signal can serve every call of a process.
  assert.deepEqual(getEventListeners(caller.signal, "abort"), []);
  await until(() => hosted.platform.toolCalls.links.length === 0);
});

test("a Task that is asked for again while its first Tools end gets others, which take its calls", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  toolCalls.lose("registered");
  hosted.sdk.tool(LOOKUP, units);
  const caller = new AbortController();
  const first = hosted.sdk.ask("Work.", { taskId: TASK, signal: caller.signal });
  await until(() => registered(hosted) === 1);
  caller.abort(new Error("the visitor left"));
  await assert.rejects(first, { message: "the visitor left" });
  await hosted.ask();
  assert.deepEqual(await hosted.call().result(), ANSWER);
  assert.equal(toolCalls.said("unregister").length, 1);
});

test("a Task keeps its Tools until its end, which a host that was cut hears when it is back", async () => {
  const hosted = await start();
  const { platform } = hosted;
  const { toolCalls } = platform;
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  toolCalls.cut();
  await until(() => toolCalls.opened === 2 && registered(hosted) === 1);
  assert.deepEqual(await hosted.call().result(), ANSWER);
  toolCalls.cut();
  hosted.end();
  await until(() => toolCalls.opened === 3 && toolCalls.links.length === 0);
  // Nobody asked for the result: the SDK does not read the Task for itself.
  assert.deepEqual(
    platform.received.filter(({ method, path }) => method === "GET" && path.startsWith(TASKS)),
    [],
  );
});

test("a Task that is asked for again after its end gives the old one back", async () => {
  // Its connection waits for the next Task, then closes.
  const hosted = await start({ host: { lingerMs: 1 } });
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  hosted.end();
  await until(() => toolCalls.links.length === 0);
  const again = await hosted.sdk.ask("Work.", { taskId: TASK });
  assert.equal(await again.result(), "ok");
  await until(() => toolCalls.links.length === 0);
  assert.equal(toolCalls.opened, 2);
  // All is well, and no line says otherwise.
  assert.deepEqual(
    hosted.logged.filter(({ level }) => level !== "info"),
    [],
  );
});

test("a Task that is asked for again while its last result waits for its receipt gives the old one back", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  toolCalls.lose("receipt");
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  const call = hosted.call();
  await call.result();
  const [link] = toolCalls.links;
  hosted.end();
  link?.say({ type: "heartbeat_request" });
  await until(() => toolCalls.said("heartbeat").length > 0);
  const again = await hosted.sdk.ask("Work.", { taskId: TASK });
  assert.equal(await again.result(), "ok");
  link?.say(receipt({ tool_call_id: call.id, run: 1 }, "unknown"));
  await until(() => toolCalls.links.length === 0);
  assert.equal(toolCalls.opened, 1);
});

test("a last result whose receipt was cut leaves again, also when its Task ended since", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  // Duale AI forgets the calls of a Task at its end.
  toolCalls.answer = (message, link) =>
    message.type === "result" ? (link.number === 1 ? [] : [receipt(message, "unknown")]) : usualAnswers(message, link);
  const call = hosted.call();
  await call.result();
  hosted.end();
  toolCalls.links[0]?.say({ type: "heartbeat_request" });
  await until(() => toolCalls.said("heartbeat").length > 0);
  toolCalls.cut();
  await until(() => toolCalls.opened === 2 && toolCalls.links.length === 0);
  assert.deepEqual(call.results, [ANSWER, ANSWER]);
  assert.match(warnings(hosted).at(-1) ?? "", /, and Duale AI did not say whether its answer counted\. /);
});

test("the next Task finds the connection of the last one open", async () => {
  const hosted = await start({ host: { lingerMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, units);
  for (const taskId of [TASK, OTHER_TASK, "task-000000000003"]) {
    await hosted.ask(taskId);
    assert.deepEqual(await hosted.call({ taskId }).result(), ANSWER);
    hosted.end(taskId);
    await until(() => registered(hosted) === 0);
  }
  assert.deepEqual([toolCalls.opened, toolCalls.links.length], [1, 1]);
  // The three offers that came, and no other one: it has no Tool any more.
  toolCalls.links[0]?.say({ type: "heartbeat_request" });
  await until(() => allowed(hosted) === 3);
  // Duale AI wants another connection in place of this one, and nobody needs it.
  toolCalls.close(null);
  await until(() => toolCalls.links.length === 0);
  assert.deepEqual([toolCalls.opened, toolCalls.log.at(-1)?.message], [1, { type: "ended", code: 1000 }]);
});

test("a Task right after another one brings no heartbeat: Duale AI was heard a moment ago", async () => {
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000, lingerMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, units);
  let requests = 0;
  for (const taskId of [TASK, OTHER_TASK, "task-000000000003"]) {
    await hosted.ask(taskId);
    assert.deepEqual([toolCalls.opened, toolCalls.said("heartbeat").length], [1, requests]);
    hosted.end(taskId);
    // With each heartbeat, a host says its free slots: it has none once it gave the last Task back.
    await until(() => {
      requests += 1;
      toolCalls.links[0]?.say({ type: "heartbeat_request" });
      return allowed(hosted) === 0;
    });
    await until(() => toolCalls.said("heartbeat").length === requests);
  }
});

test("a connection that died while it waited holds the next Task for a moment only", async () => {
  // Each heartbeat has its answer long before `deadMs`, but for those of the dead connection.
  const hosted = await start({ host: { idleMs: 60_000, deadMs: 500, lingerMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, units);
  await hosted.ask();
  hosted.end();
  // The last one that was due soon: the next one comes in a minute.
  await until(() => registered(hosted) === 0 && toolCalls.said("heartbeat").length > 0);
  toolCalls.links[0]?.hang();
  await hosted.ask(OTHER_TASK);
  assert.equal(toolCalls.opened, 2);
});

test("a line that goes silent holds an ask() for a moment only, the first one and one beside another Task", async () => {
  // While nobody waits for an answer, no heartbeat is due for a minute.
  const hosted = await start({ host: { idleMs: 60_000, deadMs: 150 } });
  const { toolCalls } = hosted.platform;
  hosted.sdk.tool(LOOKUP, units);
  toolCalls.answer = (message, link) => {
    if (link.number > 1) return usualAnswers(message, link);
    link.hang();
    return [];
  };
  await hosted.ask();
  assert.equal(toolCalls.opened, 2);
  // The last one that was due soon.
  await until(() => toolCalls.said("heartbeat").length === 1);
  toolCalls.links.at(-1)?.hang();
  await hosted.ask(OTHER_TASK);
  assert.equal(toolCalls.opened, 3);
});

// Later versions

test("a message, a field and a reason that this version does not know change nothing", async () => {
  const hosted = await start();
  const one = held();
  await serve(hosted, one.run);
  const [link] = hosted.platform.toolCalls.links;
  link?.write({ type: "weather", sky: "blue" });
  link?.write({ type: "heartbeat", number: 1, open_circuits: [], sky: "blue" });
  const call = hosted.call();
  await until(() => one.starts === 1);
  link?.write({ type: "stop", tool_call_id: call.id, run: 1, reason: "weather" });
  await until(() => one.reasons.length === 1);
  await until(() => hosted.logged.length === 2);
  const line = `s, for nothing: Duale AI no longer waits for it. ${whose(call)}`;
  assert.ok(hosted.logged[1]?.message.endsWith(line), hosted.logged[1]?.message);
  assert.equal(hosted.platform.toolCalls.opened, 1);
});

test("a short message passes between two pieces of a long one", async () => {
  // No heartbeat is due for a minute.
  const hosted = await start({ host: { busyMs: 60_000, idleMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  await serve(hosted, ({ sku }) => ({ length: sku.length }));
  const long = {
    type: "offer",
    tool_call_id: "0f".repeat(32),
    run: 1,
    registration: toolCalls.registrations[0]?.registration,
    task_id: TASK,
    tool_name: LOOKUP.name,
    input: { sku: "x".repeat(100_000) },
    remaining_ms: 60_000,
    started_by: { id: "user:1" },
    corrected_by: [],
  };
  toolCalls.links[0]?.write(long, { type: "heartbeat_request" });
  await until(() => toolCalls.said("result").length === 1);
  assert.deepEqual(toolCalls.said("result")[0]?.result, { type: "success", output: { length: 100_000 } });
  assert.equal(toolCalls.said("heartbeat").length, 1);
});

// The log

test("the log says what each host serves, and never what a call holds", async () => {
  const hosted = await start();
  const secret = "secret-7654321";
  const run: Run = ({ sku }) => {
    if (sku.startsWith("fail")) throw new Error("The stock is closed");
    return { sku, note: secret };
  };
  hosted.sdk.tool({ ...LOOKUP, name: "refund", timeoutMs: 1_500 }, units);
  await serve(hosted, run, hosted.sdk);
  await until(() => hosted.logged.length === 1);
  // An offer that cannot be read costs no other call.
  hosted.platform.toolCalls.links[0]?.write({ type: "offer", input: { sku: secret } });
  for (const sku of [`ok-${secret}`, `fail-${secret}`, { secret }]) hosted.call({ input: { sku } });
  await until(() => hosted.logged.length === 5);
  assert.equal(hosted.platform.toolCalls.opened, 1);
  const lines = messages(hosted.logged);
  assert.match(
    lines[0] ?? "",
    /^Serving 2 Tools of Agent stock-desk from .+ \(\d+\): refund \(1\.5 s\), lookup_stock \(60 s\)\. Up to 100 calls at once\.$/,
  );
  assert.ok(lines.some((line) => /cannot read: "offer"/.test(line)));
  const all = JSON.stringify([...hosted.logged, ...hosted.debugged]);
  assert.ok(!all.includes(secret) && !all.includes(hosted.platform.token), all);
});

test("each SDK tells its own logger alone what its functions did", async () => {
  const hosted = await start();
  await serve(hosted);
  const lines: string[] = [];
  const own = { ...hosted.logger, info: (line: string) => lines.push(line) };
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk", logger: own }));
  const { id } = hosted.call({ agentId: "invoice-desk" });
  await until(() => lines.some((line) => line.includes(id)));
  assert.ok(!messages(hosted.logged).some((line) => line.includes(id)));
});

test("a Tool that Duale AI stops calling on this host is told once", async () => {
  const hosted = await start();
  const { toolCalls } = hosted.platform;
  // One logger gets one line, however many SDKs share it and this host.
  await serve(hosted);
  await serve(hosted, units, hosted.another({ agentId: "invoice-desk" }));
  await until(() => hosted.logged.length === 2);
  const circuit = { agent_id: "stock-desk", tool_name: "lookup_stock", remaining_ms: 4_500 };
  let open_circuits: ToolCircuit[] = [];
  toolCalls.answer = (message, link) =>
    message.type === "heartbeat"
      ? [{ type: "heartbeat", number: message.number, open_circuits }]
      : usualAnswers(message, link);
  const beats = async (more: number): Promise<void> => {
    const { length } = toolCalls.said("heartbeat");
    await until(() => toolCalls.said("heartbeat").length > length + more);
  };
  open_circuits = [circuit];
  await beats(3);
  open_circuits = [];
  await beats(2);
  open_circuits = [circuit];
  await beats(3);
  const line = '"lookup_stock" gets no call for 5 s on this host: several runs in a row gave no result.';
  assert.deepEqual(messages(hosted.logged).slice(2), [line, line]);
});

test("a function that keeps the process from everything else is named", async () => {
  const hosted = await start({ heldMs: 40 });
  await serve(hosted, () => {
    const end = performance.now() + 100;
    while (performance.now() < end);
    return UNITS;
  });
  await hosted.call().result();
  assert.ok(
    messages(hosted.logged).some((line) => /^"lookup_stock" held the whole process for \d\.\d s\.$/.test(line)),
  );
});

test("without a logger, serveTools() shows its work on the console, and ask() only what goes wrong", async (t: TestContext) => {
  const hosted = await start();
  const infos = t.mock.method(console, "info", () => undefined).mock;
  const warnings = t.mock.method(console, "warn", () => undefined).mock;
  const sdk = hosted.another({ logger: undefined });
  sdk.tool(LOOKUP, units);
  await sdk.ask("Work.", { taskId: TASK });
  await hosted.call().result();
  await hosted.call({ input: {} }).result();
  await until(() => warnings.callCount() === 1);
  assert.equal(infos.callCount(), 0);
  hosted.end();
  await until(() => hosted.platform.toolCalls.links.length === 0);

  const served = sdk.serveTools();
  await until(() => registered(hosted) === 1);
  await hosted.call().result();
  await until(() => infos.callCount() === 2);
  process.emit("SIGTERM");
  await served;
  const { length } = infos.calls;
  await sdk.ask("Work.", { taskId: OTHER_TASK });
  for (const input of [{ sku: "sku-1" }, {}]) await hosted.call({ taskId: OTHER_TASK, input }).result();
  await until(() => warnings.callCount() === 2);
  assert.equal(infos.callCount(), length);
});

// serveTools()

const CLOSED = {
  name: "DualeAIConnectionError",
  message: "The SDK was closed before this call ended. close() stops no Task.",
};

test("a signal ends serveTools() without an error, the calls that wait, and whatever comes too late", async () => {
  const hosted = await start({ host: { stopMs: TIMING.host.stopMs } });
  const { toolCalls } = hosted.platform;
  const one = held();
  const { served } = await serve(hosted, one.run);
  await serve(hosted, one.run, hosted.another({ agentId: "refund-desk" }));
  const waiting = (await hosted.sdk.ask("Work.", { taskId: OTHER_TASK })).result();
  waiting.catch(() => undefined);
  hosted.call();
  hosted.call({ agentId: "refund-desk" });
  await until(() => one.starts === 2);
  assert.ok(one.leftMs() > 50_000);

  process.emit("SIGTERM");
  // The README promises it.
  assert.ok(one.leftMs() <= 8_000 && one.leftMs() > 5_000);
  await until(() => toolCalls.said("slots").at(-1)?.stopping === true);
  // No new Tool while the process stops: nobody would answer its calls.
  const late = hosted.another({ agentId: "invoice-desk" });
  late.tool(LOOKUP, units);
  await assert.rejects(late.serveTools(), DualeAIConnectionError);
  // Nor a new Task.
  const asked = submitted(hosted);
  for (const sdk of [hosted.sdk, late]) await assert.rejects(sdk.ask("Work.", { taskId: "task-000000000003" }), CLOSED);
  assert.equal(submitted(hosted), asked);
  one.release(UNITS);
  await served;
  await assert.rejects(waiting, CLOSED);
  const lines = messages(hosted.logged);
  assert.ok(lines.includes("Stopping: 2 calls still run, 8 s at most."), lines.join("\n"));
  assert.equal(lines.at(-1), "Stopped.");
  // The SDK works after it: only `close()` ends it.
  await until(() => toolCalls.links.length === 0);
  await hosted.sdk.ask("Work.", { taskId: TASK });
  assert.equal(toolCalls.said("slots").at(-1)?.stopping, false);
});

test(
  "a process can have many hosts: none adds a listener that Node takes for a leak, and a signal stops them all",
  LONG,
  async () => {
    const hosted = await start();
    const listeners = (): number[] => ["SIGTERM", "SIGINT", "exit"].map((name) => process.listenerCount(name));
    const before = listeners();
    const all: Promise<void>[] = [];
    for (let count = 0; count <= EventEmitter.defaultMaxListeners; count += 1) {
      const sdk = hosted.another({ token: hosted.platform.tokenOf(`customer-${count}`) });
      all.push((await serve(hosted, units, sdk)).served);
    }
    assert.ok(listeners().every((count) => count <= EventEmitter.defaultMaxListeners));
    process.emit("SIGTERM");
    await Promise.all(all);
    // The signals are those of the process again.
    assert.deepEqual(listeners(), before);
  },
);

test("a host that starts while another one stops has the next signal for itself", async () => {
  const hosted = await start({ host: { stopMs: 60_000 } });
  const one = held();
  const first = await serve(hosted, one.run);
  hosted.call();
  await until(() => one.starts === 1);
  process.emit("SIGTERM");
  const later = await serve(hosted, units, hosted.another({ token: hosted.platform.tokenOf("customer-1") }));
  one.release(UNITS);
  await first.served;
  // The second signal of a host ends the process: this one is the first of the later host.
  process.emit("SIGTERM");
  await later.served;
});

test(
  "with the waits of a customer, a platform that says nothing any more does not keep the process, and the log tells its last result",
  LONG,
  async () => {
    // Ten times shorter: so is the limit below.
    const { stopMs, receiptsMs, muteMs } = TIMING.host;
    const waits = { stopMs: stopMs / 10, receiptsMs: receiptsMs / 10, muteMs: muteMs / 10 };
    const hosted = await start({ host: waits });
    const [one, endless] = [held(), held(true)];
    const { served } = await serve(hosted, (input, context) =>
      (input.sku === "endless" ? endless : one).run(input, context),
    );
    const call = hosted.call();
    hosted.call({ input: { sku: "endless" } });
    await until(() => one.starts === 1 && endless.starts === 1);
    for (const link of hosted.platform.toolCalls.links) link.hang();
    process.emit("SIGTERM");
    one.release(UNITS);
    let isOver = false;
    void served.then(() => (isOver = true));
    // The README says that 15 s are enough.
    await comesWithin(1_500, () => isOver);
    const [told, last] = messages(hosted.logged).slice(-2);
    assert.equal(
      told?.replace(/\d+\.\d s/, "… s"),
      `"lookup_stock" ended after … s, and Duale AI did not say whether its answer counted. ${whose(call)}`,
    );
    assert.equal(last, "Stopped.");
  },
);

test("a signal before Duale AI took the Tools ends serveTools() at once", async () => {
  const hosted = await start({ host: { stopMs: 60_000, receiptsMs: 60_000 } });
  const { toolCalls } = hosted.platform;
  toolCalls.answer = () => [];
  hosted.sdk.tool(LOOKUP, units);
  // At once, before anything is sent.
  const early = hosted.sdk.serveTools();
  process.emit("SIGINT");
  await early;
  assert.deepEqual([messages(hosted.logged), hosted.platform.outer], [[], []]);

  const served = hosted.sdk.serveTools();
  await until(() => toolCalls.said("hello").length > 0);
  process.emit("SIGINT");
  await served;
  assert.deepEqual(messages(hosted.logged), ["Stopping: no call runs.", "Stopped."]);
});

test("serveTools() refuses what cannot work, and says what to do", async () => {
  const hosted = await start();
  const { sdk } = hosted;
  const refused = (message: string) => ({ name: "ConfigurationError", message });
  await assert.rejects(sdk.serveTools(), refused("serveTools() has no Tool to serve: call sdk.tool() before it."));
  const { served } = await serve(hosted);
  await assert.rejects(sdk.serveTools(), refused("serveTools() runs already: one call serves every Tool."));
  assert.throws(() => sdk.tool({ ...LOOKUP, name: "refund" }, units), {
    name: "TypeError",
    message: 'Tool "refund" is declared after serveTools(): declare every Tool before it',
  });
  await sdk.close();
  await served;
  await assert.rejects(sdk.serveTools(), DualeAIConnectionError);
  await assert.rejects(sdk.ask("Work."), DualeAIConnectionError);

  const signIn = { getCredential: () => Promise.reject(new Error("not called")) };
  const person = createSdk({ signIn, tenantId: "acme", agentId: "stock-desk" });
  const needs = "needs a service token: an SDK that signs a person in hosts no Tool.";
  await assert.rejects(person.serveTools(), refused(`serveTools() ${needs}`));
  assert.throws(() => person.tool(LOOKUP, units), refused(`tool() ${needs}`));
});

test("serveTools() needs a process that stays up", async () => {
  const hosted = await start();
  hosted.sdk.tool(LOOKUP, units);
  for (const place of [{ window: { document: {} } }, { navigator: { userAgent: "Cloudflare-Workers" } }]) {
    await withGlobals(place, () =>
      assert.rejects(hosted.sdk.serveTools(), {
        name: "ConfigurationError",
        message: "serveTools() needs a process that stays up, on Node or Bun.",
      }),
    );
  }
  assert.equal(hosted.platform.toolCalls.opened, 0);
});
