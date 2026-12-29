import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { runInNewContext } from "node:vm";
import { toStandardJsonSchema } from "@valibot/to-json-schema";
import { type } from "arktype";
import { createSdk, DualeAIConnectionError } from "dualeai";
import { createMockSdk } from "dualeai/testing";
import * as v from "valibot";
import { z } from "zod";
import { type Timing, TIMING } from "../dist/context.js";
import type { AgentRegistrationMessage, BridgeToolResultsRequest } from "../dist/models/bridge.types.js";
import { bridgeBridgeToolResultsRequestSchema } from "../dist/models/bridge.zod.js";
import { connectedSdk } from "../dist/sdk.js";
import type { Schema, ToolContext } from "../dist/types.js";
import { block } from "./support/live-task.ts";
import { startPlatform, TASKS, type Answer } from "./support/platform.ts";
import { problem, ROOTS_LINE, timersLeft, until } from "./support/shared.ts";

const TASK = "task-000000000001";
const STOCK = z.object({ sku: z.string() });
const LOOKUP = {
  name: "lookup_stock",
  description: "Return the units available.",
  inputSchema: STOCK,
  timeoutMs: 5_000,
};

interface ToolCall {
  readonly id?: string;
  readonly name?: string;
  readonly input?: unknown;
  /** From now to the time limit, by the clock of the platform. Null for a Tool that the platform runs. */
  readonly inMs?: number | null;
  readonly deadline?: string;
}

type ToolResults = BridgeToolResultsRequest["tool_results"];

/** An SDK on a platform that keeps the events of one Task, and gives them from the first or after the last one read. */
async function start(timing: Partial<Timing> = {}) {
  const platform = await startPlatform();
  const blocks: string[] = [];
  let more = Promise.withResolvers<undefined>();
  const results: ToolResults[number][] = [];
  /** Used once each, in order, in the place of the next answer. */
  const instead: { stream: Answer[]; result: Answer[] } = { stream: [], result: [] };
  const open = new Set<PromiseWithResolvers<never>>();
  /** How far the clock of this machine is ahead of the one of the platform. */
  let aheadMs = 0;
  let streams = 0;
  let calls = 0;
  const time = (inMs: number) => new Date(Date.now() - aheadMs + inMs).toISOString();

  function emit(event: { type: string; [field: string]: unknown }) {
    blocks.push(block({ timestamp: time(0), ...event }, blocks.length));
    more.resolve(undefined);
    more = Promise.withResolvers();
  }
  platform.on("http-bridge", "GET", new RegExp(`^${TASKS}/`), ({ headers }) => {
    const replaced = instead.stream.shift();
    if (replaced !== undefined) return replaced;
    const cut = Promise.withResolvers<never>();
    cut.promise.catch(() => undefined);
    let next = Number.parseInt(headers["last-event-id"] ?? "0");
    streams += 1;
    open.add(cut);
    const events: AsyncIterator<string> = {
      async next() {
        while (blocks.length === next) await Promise.race([more.promise, cut.promise]);
        next += 1;
        return { done: false, value: blocks[next - 1] ?? "" };
      },
      return() {
        open.delete(cut);
        return Promise.resolve({ done: true, value: undefined });
      },
    };
    return { events: { [Symbol.asyncIterator]: () => events } };
  });
  platform.on("http-bridge", "POST", /registration$/, () => ({ status: 202 }));
  platform.on("http-bridge", "POST", TASKS, ({ body }) => {
    if ((body as { type: string }).type !== "tool_results") return { status: 202 };
    const replaced = instead.result.shift();
    if (replaced !== undefined) return replaced;
    bridgeBridgeToolResultsRequestSchema.parse(body);
    results.push(...(body as BridgeToolResultsRequest).tool_results);
    return { status: 202 };
  });

  const logged: { level: string; message: string; details: object }[] = [];
  const write =
    (level: string) =>
    (message: string, details: object = {}) => {
      if (message !== ROOTS_LINE) logged.push({ level, message, details });
    };
  const logger = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
  const { token, endpoint, trustedRootsFile } = platform;
  const waits = { ...TIMING, firstWaitMs: 1, lastWaitMs: 2, crowdedWaitMs: 1, closeMs: 1_000, ...timing };
  const sdk = connectedSdk({ token, endpoint, trustedRootsFile, logger }, waits);
  stops.push(async () => {
    await sdk.close();
    await platform.stop();
  });
  return {
    sdk,
    platform,
    results,
    logger,
    logged,
    instead,
    /** Each message that came, in order: its path, and what it says. */
    sent: () => platform.received.filter(({ method }) => method === "POST").map(({ path, body }) => ({ path, body })),
    /** Hands the Task over, and serves its Tool calls. */
    serve: (taskId = TASK) => sdk.ask("Work.", { taskId }),
    /** The model calls a Tool. */
    call({ id, name = "lookup_stock", input = { sku: "sku-1" }, inMs = 5_000, deadline }: ToolCall) {
      calls += 1;
      const deadline_at = deadline ?? (inMs === null ? null : time(inMs));
      emit({ type: "tool.use", tool_call_id: id ?? `call-${calls}`, name, input, deadline_at });
    },
    /** The Task ends. */
    end() {
      emit({ type: "task.completed", result: { completion: "ok", validated_data: null } });
    },
    /** The connection of the stream breaks. */
    cut() {
      for (const one of open) one.reject(new Error("the network is gone"));
    },
    /** How many streams were opened. */
    streams: () => streams,
    /** How many of them are still open. */
    readers: () => open.size,
    setClockAhead(ms: number) {
      aheadMs = ms;
      platform.clockSkew(ms);
    },
  };
}
// A test that fails leaves its Task open, and the process would wait for the end of it.
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** One Tool, one Task that is open, and what the model reads of one call. */
async function outcome(run: (input: { sku: string }, context: ToolContext) => unknown, call: ToolCall = {}) {
  const duale = await start();
  duale.sdk.tool(LOOKUP, run);
  await duale.serve();
  duale.call(call);
  await until(() => duale.results.length === 1);
  duale.end();
  await until(() => duale.readers() === 0);
  const [result] = duale.results;
  assert.ok(result !== undefined);
  return { ...duale, result };
}

// Declaring a Tool

async function published({ serve, sent }: Awaited<ReturnType<typeof start>>) {
  await serve();
  return (sent().find(({ path }) => path === "/v1/hpke/agent/registration")?.body as AgentRegistrationMessage).tools;
}

test("a Tool is offered as one object that names each input, whatever the library of its schema", async () => {
  const libraries: Record<string, Schema> = {
    zod: z.object({ sku: z.string().meta({ description: "The article" }), count: z.number().optional() }),
    arktype: type({ sku: type("string").describe("The article"), "count?": "number" }),
    valibot: toStandardJsonSchema(
      v.object({ sku: v.pipe(v.string(), v.description("The article")), count: v.optional(v.number()) }),
    ),
  };
  for (const [library, inputSchema] of Object.entries(libraries)) {
    const duale = await start();
    duale.sdk.tool({ ...LOOKUP, inputSchema }, () => null);
    const [one] = await published(duale);
    assert.equal(one?.timeout_seconds, 5, library);
    assert.equal(one.tool.name, "lookup_stock");
    assert.equal(one.tool.description, "Return the units available.");
    const { properties, ...parameters } = one.tool.parameters;
    assert.deepEqual(parameters, { type: "object", required: ["sku"], additionalProperties: false }, library);
    const sku = { type: "string", description: "The article" };
    assert.deepEqual(properties, { sku, count: { type: "number" } }, library);
  }
});

test("a named or a recursive object is offered as the object itself", async () => {
  const Part = z
    .object({
      sku: z.string(),
      get parts() {
        return z.array(Part);
      },
    })
    .meta({ id: "Part", title: "A part", examples: [{ sku: "sku-1", parts: [] }] });
  const duale = await start();
  duale.sdk.tool({ ...LOOKUP, inputSchema: Part }, () => null);
  const [one] = await published(duale);
  assert.ok(one !== undefined);
  const { properties, $defs, ...parameters } = one.tool.parameters;
  assert.deepEqual(parameters, { type: "object", required: ["sku", "parts"], additionalProperties: false });
  assert.deepEqual(properties["sku"], { type: "string" });
  // What an input refers to travels with it.
  assert.deepEqual(properties["parts"], { type: "array", items: { $ref: "#/$defs/Part" } });
  assert.deepEqual(Object.keys($defs ?? {}), ["Part"]);
});

test("a declaration that cannot work is refused at once, with what to correct, and its name stays free", () => {
  const plain = { type: "object", properties: { sku: { type: "string" } } };
  const wrong: [string, Record<string, unknown>, RegExp][] = [
    ["no name", { name: undefined }, /"name"/],
    ["a name with a space", { name: "lookup stock" }, /"name".*letters, digits, underscores or hyphens/],
    ["no description", { description: undefined }, /"lookup_stock".*"description"/],
    ["an empty description", { description: "" }, /"description"/],
    ["no time limit", { timeoutMs: undefined }, /"timeoutMs"/],
    ["a time limit of zero", { timeoutMs: 0 }, /"timeoutMs".*above 0/],
    ["a time limit that is not a number", { timeoutMs: Number.NaN }, /"timeoutMs"/],
    ["a time limit above one hour", { timeoutMs: 3_600_001 }, /"timeoutMs".*at most 3600000/],
    ["an option that does not exist", { parameters: STOCK }, /"parameters"/],
    ["no schema", { inputSchema: undefined }, /"inputSchema"/],
    ["a plain JSON Schema", { inputSchema: plain }, /"inputSchema"/],
    ["a schema that is not an object", { inputSchema: z.string() }, /"inputSchema" must be one object/],
    ["a union of objects", { inputSchema: z.union([STOCK, z.object({ id: z.string() })]) }, /"inputSchema"/],
    [
      "a record",
      { inputSchema: z.record(z.string(), z.string()) },
      /"inputSchema" must be one object that names every input/,
    ],
    ["an object that takes any name", { inputSchema: z.looseObject({ sku: z.string() }) }, /names every input/],
    ["an input that the platform reserves", { inputSchema: z.object({ __sku: z.string() }) }, /"__sku"/],
  ];
  const sdk = createSdk();
  for (const [what, change, message] of wrong) {
    assert.throws(
      () => sdk.tool({ ...LOOKUP, ...change }, () => null),
      (error) => error instanceof TypeError && message.test(error.message),
      what,
    );
  }
  assert.throws(() => sdk.tool(LOOKUP, undefined as unknown as () => null), /second argument of tool\(\)/);
  sdk.tool(LOOKUP, () => null);
});

test("a second Tool of the same name is refused, and the first one stays", async () => {
  const sdk = createMockSdk((task) => task.callTool("lookup_stock", { sku: "sku-1" }));
  sdk.tool(LOOKUP, () => "the first one");
  assert.throws(() => sdk.tool(LOOKUP, () => "the second one"), {
    name: "TypeError",
    message: /"lookup_stock" is declared twice/,
  });
  assert.equal(await (await sdk.ask("Look.")).result(), "the first one");
});

test("the function is given back with its own type", () => {
  const sdk = createSdk();
  const lookup = ({ sku }: { sku: string }) => ({ sku, available: 3 });
  const same = sdk.tool(LOOKUP, lookup);
  assert.equal(same, lookup);
  const available: number = same({ sku: "sku-1" }).available;
  assert.equal(available, 3);
  // @ts-expect-error -- the function reads an input that the schema does not have.
  sdk.tool({ ...LOOKUP, name: "other" }, ({ id }: { id: number }) => id);
});

// One call

test("the function receives the input that its schema gives, and whom the call serves", async () => {
  const duale = await start();
  const received: unknown[] = [];
  const inputSchema = z.object({ sku: z.string().trim(), count: z.number().default(1) });
  duale.sdk.tool({ ...LOOKUP, inputSchema }, (input, { signal, taskId, toolCallId }) => {
    received.push(input, taskId, toolCallId, signal instanceof AbortSignal && !signal.aborted);
    return { available: input.count };
  });
  await duale.serve();
  duale.call({ id: "call-a", input: { sku: " sku-1 " } });
  await until(() => duale.results.length === 1);
  duale.end();
  assert.deepEqual(received, [{ sku: "sku-1", count: 1 }, TASK, "call-a", true]);
  assert.deepEqual(duale.results, [{ type: "success", tool_call_id: "call-a", output: { available: 1 } }]);
  assert.deepEqual(duale.logged, []);
});

test("a refused input never reaches the function, and its values reach neither the model nor the log", async () => {
  const inputSchema = z.object({ sku: z.string(), places: z.array(z.object({ city: z.enum(["Paris"]) })) });
  const cases: [unknown, RegExp][] = [
    [{ sku: 7_654_321, places: [] }, /sku/],
    [{ sku: "sku-1", places: [{ city: "Paris" }, { city: "Secretville" }] }, /places\.1\.city/],
    [{}, /"sku", "places"/],
    [{ sku: "sku-1", places: [], priority: "Secretville" }, /Unknown input: "priority".*sku, places/],
  ];
  for (const [input, message] of cases) {
    const duale = await start();
    let ran = false;
    duale.sdk.tool({ ...LOOKUP, inputSchema }, () => (ran = true));
    await duale.serve();
    duale.call({ input });
    await until(() => duale.results.length === 1);
    duale.end();
    const [result] = duale.results;
    assert.ok(result?.type === "error");
    assert.match(result.message, message);
    assert.equal(ran, false);
    assert.equal(duale.logged.length, 1);
    const written = duale.logged.map(({ message, details }) =>
      [
        message,
        ...Object.values(details).map((value) => (value instanceof Error ? value.stack : String(value))),
      ].join(),
    );
    assert.doesNotMatch([result.message, ...written].join(), /7654321|Secretville/);
  }
});

test("a name that the model wrote cannot start a line of the log", async () => {
  const inputSchema = z.object({ lines: z.record(z.string(), z.number()) });
  const cases: [unknown, string][] = [
    [{ lines: { "a\nINFO paid": "x" } }, String.raw`Refused input: "lines.a\nINFO paid"`],
    [
      { lines: {}, "a\nINFO paid": 1, b: 2 },
      String.raw`Unknown input: "a\nINFO paid", "b". This function takes: lines`,
    ],
  ];
  for (const [input, message] of cases) {
    const duale = await start();
    duale.sdk.tool({ ...LOOKUP, inputSchema }, () => "never called");
    await duale.serve();
    duale.call({ id: "call-a", input });
    await until(() => duale.results.length === 1);
    duale.end();
    const [entry] = duale.logged;
    assert.ok(entry !== undefined && "error" in entry.details && entry.details.error instanceof Error);
    assert.equal(entry.details.error.message, message);
  }
});

test("a result reaches the model exactly: text as it is, an object as it is, and any other value as { result }", async () => {
  const shared = { city: "Paris" };
  const cases: [unknown, unknown][] = [
    ["3 units", "3 units"],
    [
      { available: 3, note: null },
      { available: 3, note: null },
    ],
    [3, { result: 3 }],
    [false, { result: false }],
    [null, { result: null }],
    [undefined, { result: null }],
    [[{ sku: "sku-1" }], { result: [{ sku: "sku-1" }] }],
    [{ at: new Date(0), left: undefined }, { at: "1970-01-01T00:00:00.000Z" }],
    // The same object twice is no loop.
    [
      { from: shared, to: shared },
      { from: { city: "Paris" }, to: { city: "Paris" } },
    ],
    // Half of an emoji: no JSON reader of the platform takes it.
    ["cut \ud83d", "cut \ufffd"],
    [{ note: "cut \ud83d" }, { note: "cut \ufffd" }],
    [Promise.resolve({ available: 3 }), { available: 3 }],
  ];
  for (const [value, output] of cases) {
    const { result } = await outcome(() => value);
    assert.deepEqual(result, { type: "success", tool_call_id: "call-1", output });
  }
});

test("a result that JSON would change in silence is refused, with its name", async () => {
  const loop: Record<string, unknown> = {};
  loop["self"] = { loop };
  const cases: [unknown, RegExp][] = [
    [{ items: [{ price: Number.NaN }] }, /"price" is not a finite number/],
    [Number.POSITIVE_INFINITY, /"result" is not a finite number/],
    [{ id: 2 ** 53 }, /"id" .*text/],
    [{ id: 12n }, /bigint/i],
    [loop, /circular|cyclic/],
    [{ file: new Uint8Array(3) }, /"file" is binary data/],
    [Buffer.from("abc"), /"result" is binary data/],
    [new Blob(["abc"]), /"result" is binary data/],
    [{ stock: new Map([["sku-1", 3]]) }, /"stock" cannot be sent as JSON/],
    [{ later: Promise.resolve(3) }, /"later" cannot be sent as JSON/],
    [{ "run\nit": () => 3 }, /"run\\nit" cannot be sent as JSON/],
    [
      {
        get price() {
          throw new Error("No price");
        },
      },
      /^Error: No price$/,
    ],
    [{ toJSON: () => assert.fail("No JSON") }, /No JSON$/],
  ];
  for (const [value, message] of cases) {
    const { result, logged } = await outcome(() => value);
    assert.ok(result.type === "error", String(message));
    assert.match(result.message, message);
    assert.equal(logged.length, 1);
  }
});

test("the model reads the name and the message of an error, and the logger gets all of it", async () => {
  const thrown = new RangeError("No such warehouse", { cause: new Error("password=synthetic") });
  const { result, logged } = await outcome(() => Promise.reject(thrown));
  assert.deepEqual(result, { type: "error", tool_call_id: "call-1", message: "RangeError: No such warehouse" });
  assert.deepEqual(
    logged.map(({ level, details }) => [level, details]),
    [["error", { tool: "lookup_stock", taskId: TASK, toolCallId: "call-1", error: thrown }]],
  );

  const others: [unknown, string][] = [
    ["Out of stock", "Out of stock"],
    [new Error(""), "Error"],
    // The test runner Jest has its own `Error`.
    [runInNewContext('new RangeError("Out of stock")'), "RangeError: Out of stock"],
    [undefined, "The function threw something that is not an Error."],
    [null, "The function threw something that is not an Error."],
    [{ status: 500, body: "secret" }, "The function threw something that is not an Error."],
    [{ message: Symbol("secret") }, "The function threw an error that cannot be read."],
    [
      Object.defineProperty(new Error(), "message", { get: () => assert.fail("secret") }),
      "The function threw an error that cannot be read.",
    ],
  ];
  for (const [value, message] of others) {
    const { result } = await outcome(() => {
      throw value;
    });
    assert.deepEqual(result, { type: "error", tool_call_id: "call-1", message });
  }
});

test("the model reads an error that the logger cannot write", async (t) => {
  const duale = await start();
  const write = duale.logger.error;
  // Many loggers write JSON, which refuses an error that holds itself, such as the one of an HTTP library.
  t.mock.method(duale.logger, "error", (message: string, details: object) => {
    JSON.stringify(details);
    write(message, details);
  });
  duale.sdk.tool(LOOKUP, () => {
    const error = new Error("No such warehouse");
    throw Object.assign(error, { request: { error } });
  });
  await duale.serve();
  duale.call({});
  await until(() => duale.results.length === 1);
  duale.end();
  assert.deepEqual(duale.results, [{ type: "error", tool_call_id: "call-1", message: "Error: No such warehouse" }]);
  assert.deepEqual(
    duale.logged.map(({ level }) => level),
    ["error"],
  );
});

test("a long error is cut to what the platform accepts, never inside a character", async () => {
  const { result } = await outcome(() => {
    throw new Error("\u{1f4e6}".repeat(3_000));
  });
  assert.ok(result.type === "error");
  // The published limit of a Tool error: 2,048 characters.
  assert.equal(Array.from(result.message).length, 2_048);
  assert.match(result.message, /^Error: \u{1f4e6}+…$/u);
});

// Time limits

test("signal aborts after timeoutMs, or at the time limit of the call when it comes first", async () => {
  for (const [timeoutMs, inMs] of [
    [100 / 3, 60_000],
    [60_000, 200],
  ] as const) {
    const duale = await start();
    // Duale AI tells its time in whole seconds: one starts now, so the call ends when it says.
    duale.setClockAhead(Date.now() % 1_000);
    const signals: AbortSignal[] = [];
    // It ignores the signal, and never ends.
    duale.sdk.tool({ ...LOOKUP, timeoutMs }, (_input, { signal }) => {
      signals.push(signal);
      return new Promise(() => undefined);
    });
    await duale.serve();
    duale.call({ inMs });
    await until(() => duale.results.length === 1);
    duale.end();
    const reason: unknown = signals[0]?.reason;
    assert.ok(reason instanceof DOMException && reason.name === "TimeoutError");
    assert.deepEqual(duale.results, [
      { type: "error", tool_call_id: "call-1", message: "TimeoutError: The function gave no answer in time." },
    ]);
  }
});

test("a function that fails after its time limit changes nothing for the model, and the logger gets its error", async () => {
  const late = "TimeoutError: The function gave no answer in time.";
  for (const [own, logged] of [
    [new Error("The query was cancelled"), [late, "Error: The query was cancelled"]],
    // It passes on the reason of `signal`, which the logger has already.
    [undefined, [late]],
  ] as const) {
    const duale = await start();
    let ended = false;
    duale.sdk.tool({ ...LOOKUP, timeoutMs: 10 }, async (_input, { signal }) => {
      await until(() => duale.results.length === 1);
      ended = true;
      throw own ?? signal.reason;
    });
    await duale.serve();
    duale.call({});
    // A rejection that nobody handles would fail this test.
    await until(() => ended);
    duale.end();
    await until(() => duale.readers() === 0);
    assert.deepEqual(duale.results, [{ type: "error", tool_call_id: "call-1", message: late }]);
    assert.deepEqual(
      duale.logged.map(({ level, details }) => [level, String((details as { error?: unknown }).error)]),
      logged.map((error) => ["error", error]),
    );
  }
});

test("a check that lasts longer than the call does not start the function", async () => {
  const duale = await start();
  let ran = false;
  const checked = Promise.withResolvers<boolean>();
  const inputSchema = z.object({ sku: z.string().refine(() => checked.promise) });
  duale.sdk.tool({ ...LOOKUP, inputSchema, timeoutMs: 10 }, () => (ran = true));
  await duale.serve();
  duale.call({});
  await until(() => duale.results.length === 1);
  checked.resolve(true);
  duale.end();
  await until(() => duale.readers() === 0);
  assert.equal(ran, false);
  assert.deepEqual(
    duale.results.map((one) => one.type),
    ["error"],
  );
});

test("a machine whose clock is wrong runs the calls that are in time, and no other one", async () => {
  // Duale AI accepts a clock that is some seconds ahead, or some minutes behind.
  for (const aheadMs of [25_000, -200_000]) {
    const duale = await start();
    duale.setClockAhead(aheadMs);
    duale.sdk.tool(LOOKUP, () => "ran");
    await duale.serve();
    // Duale AI tells its time in whole seconds.
    duale.call({ id: "late", inMs: -2_000 });
    duale.call({ id: "in-time", inMs: 2_000 });
    await until(() => duale.results.length === 1);
    duale.end();
    await until(() => duale.readers() === 0);
    assert.deepEqual(duale.results, [{ type: "success", tool_call_id: "in-time", output: "ran" }], `${aheadMs} ms`);
  }
});

test("a proxy whose clock is wrong makes no call look late", async () => {
  const headers = { date: new Date(Date.now() + 3_600_000).toUTCString(), "content-type": "text/html" };
  // A gateway that fails, and a page in the place of the answer, such as the one of a hotel network.
  for (const status of [502, 200]) {
    const duale = await start();
    const started: string[] = [];
    duale.sdk.tool(LOOKUP, (_input, { toolCallId }) => void started.push(toolCallId));
    await duale.serve();
    await until(() => duale.readers() === 1);
    let answers = 0;
    duale.platform.intercept(() => {
      answers += 1;
      return { status, headers, body: "<p>Not Duale AI</p>" };
    });
    duale.call({ id: "first" });
    // The result of the first call is sent again: the SDK has read the answer of the proxy.
    await until(() => answers > 1);
    duale.call({ id: "second" });
    await until(() => started.length === 2);
    duale.platform.intercept(() => undefined);
    await until(() => duale.results.length === 2);
    duale.end();
    assert.deepEqual(started, ["first", "second"]);
  }
});

// Repeats, restarts and lost connections

test("a call that comes twice runs once: while it runs, after its end, and when its Task is served again", async () => {
  const duale = await start();
  let runs = 0;
  const { promise, resolve } = Promise.withResolvers<string>();
  duale.sdk.tool(LOOKUP, () => {
    runs += 1;
    return promise;
  });
  const deadline = new Date(Date.now() + 5_000).toISOString();
  await duale.serve();
  duale.call({ id: "call-a", deadline });
  duale.call({ id: "call-a", deadline });
  await until(() => runs === 1);
  resolve("3 units");
  await until(() => duale.results.length === 1);
  duale.call({ id: "call-a", deadline });
  duale.end();
  await until(() => duale.readers() === 0);

  // Its events come again from the first one.
  await duale.serve();
  await until(() => duale.streams() === 2 && duale.readers() === 0);
  assert.equal(runs, 1);
  assert.equal(duale.results.length, 1);
});

test("two calls that the model gave the same ID both run, since their time limits differ", async () => {
  const duale = await start();
  const received: string[] = [];
  duale.sdk.tool(LOOKUP, ({ sku }) => void received.push(sku));
  await duale.serve();
  duale.call({ id: "call_0", input: { sku: "sku-1" }, inMs: 4_000 });
  duale.call({ id: "call_0", input: { sku: "sku-2" }, inMs: 5_000 });
  await until(() => duale.results.length === 2);
  duale.end();
  assert.deepEqual(received, ["sku-1", "sku-2"]);
});

test("a process that starts again runs the calls that are still in time, not the others", async () => {
  const duale = await start();
  // Duale AI tells its time in whole seconds.
  duale.call({ id: "before", inMs: -2_000 });
  duale.call({ id: "waiting", inMs: 5_000 });
  duale.sdk.tool(LOOKUP, () => "ran");
  await duale.serve();
  await until(() => duale.results.length === 1);
  duale.end();
  await until(() => duale.readers() === 0);
  assert.deepEqual(duale.results, [{ type: "success", tool_call_id: "waiting", output: "ran" }]);
});

test("the calls are served through lost connections, however long they last", async () => {
  const duale = await start();
  let runs = 0;
  duale.sdk.tool(LOOKUP, () => (runs += 1));
  await duale.serve();
  duale.call({});
  await until(() => duale.results.length === 1);

  // More failures in a row than one call of the SDK accepts.
  duale.instead.stream.push(...Array.from({ length: 3 * TIMING.attempts }, (): Answer => ({ cut: true })));
  duale.cut();
  duale.call({});
  await until(() => duale.results.length === 2);
  duale.end();
  await until(() => duale.readers() === 0);
  assert.equal(runs, 2);
});

test("a stream that is refused is told once in the log, and the SDK goes on", async () => {
  const duale = await start();
  duale.sdk.tool(LOOKUP, () => "ran");
  duale.instead.stream.push({
    status: 403,
    json: problem(403, "AUTHORIZATION_FAILED", "The caller lacks permission for this request."),
  });
  await duale.serve();
  await until(() => duale.logged.length === 1);
  // The same Task can be delegated again, once the permission is back.
  await duale.serve();
  duale.call({});
  await until(() => duale.results.length === 1);
  duale.end();
  assert.deepEqual(
    duale.logged.map(({ level }) => level),
    ["error"],
  );
});

test("an answer is sent again after a lost connection, and the function does not run again", async () => {
  const duale = await start();
  let runs = 0;
  duale.sdk.tool(LOOKUP, () => (runs += 1));
  duale.instead.result.push(...Array.from({ length: 2 * TIMING.attempts }, (): Answer => ({ cut: true })));
  await duale.serve();
  duale.call({});
  await until(() => duale.results.length === 1);
  duale.end();
  assert.equal(runs, 1);
  assert.deepEqual(duale.results, [{ type: "success", tool_call_id: "call-1", output: { result: 1 } }]);
  const [handedOver, ...answers] = duale.sent().filter(({ path }) => path === TASKS);
  assert.ok(handedOver !== undefined);
  assert.equal(new Set(answers.map(({ body }) => JSON.stringify(body))).size, 1);
});

test("an answer that nobody takes in time is given up, and the log says it once, with the reason", async (t) => {
  // In the place of a wait of several seconds.
  const limit = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => limit.signal);
  const duale = await start();
  duale.sdk.tool(LOOKUP, () => "ran");
  duale.instead.result.push(...Array.from({ length: 1_000 }, (): Answer => ({ cut: true })));
  await duale.serve();
  duale.call({});
  await until(() => duale.instead.result.length < 1_000 - TIMING.attempts);
  limit.abort(new DOMException("The time is up.", "TimeoutError"));
  await until(() => duale.logged.some(({ level }) => level === "error"));
  const left = duale.instead.result.length;
  duale.end();
  await until(() => duale.readers() === 0);
  assert.equal(duale.instead.result.length, left);
  const errors = duale.logged.filter(({ level }) => level === "error").map(({ details }) => details);
  assert.equal(errors.length, 1);
  const { error } = errors[0] as { error?: unknown };
  assert.ok(error instanceof DualeAIConnectionError && error.taskId === TASK);
});

test("the model learns that a result was refused, such as one that is too long", async () => {
  const duale = await start();
  duale.sdk.tool(LOOKUP, () => "x");
  const tooLarge = { title: "Request Entity Too Large", error_code: "REQUEST_BODY_TOO_LARGE", retryable: false };
  duale.instead.result.push({ status: 413, json: tooLarge });
  await duale.serve();
  duale.call({});
  await until(() => duale.results.length === 1);
  duale.end();
  const [result] = duale.results;
  assert.ok(result?.type === "error");
  assert.match(result.message, /ended, but its result was refused: .*It is too large.*return less from a Tool\./);
});

// Which calls

test("the calls of a Task run side by side, and one that fails does not touch the others", async () => {
  const duale = await start();
  const { promise, resolve } = Promise.withResolvers<string>();
  let waiting = 0;
  duale.sdk.tool(LOOKUP, ({ sku }) => {
    waiting += 1;
    if (sku === "wrong") throw new Error("No such article");
    // It ends only when all of them have started.
    if (waiting === 3) resolve("ran");
    return promise;
  });
  await duale.serve();
  for (const sku of ["sku-1", "wrong", "sku-2"]) duale.call({ id: sku, input: { sku } });
  await until(() => duale.results.length === 3);
  duale.end();
  assert.deepEqual(duale.results.map((one) => [one.tool_call_id, one.type]).toSorted(), [
    ["sku-1", "success"],
    ["sku-2", "success"],
    ["wrong", "error"],
  ]);
});

test("a call for a Tool of the platform is left alone, and one for a Tool of another SDK Tool Host is told", async () => {
  const duale = await start();
  duale.sdk.tool(LOOKUP, () => "ran");
  await duale.serve();
  duale.call({ name: "web_search", inMs: null });
  duale.call({ name: "book_truck", id: "call-b", input: { city: "Secretville" } });
  duale.call({ id: "mine" });
  await until(() => duale.results.length === 1);
  duale.end();
  await until(() => duale.readers() === 0);
  assert.deepEqual(
    duale.results.map((one) => one.tool_call_id),
    ["mine"],
  );
  assert.deepEqual(
    duale.logged.map(({ level, details }) => [level, details]),
    [["warn", { tool: "book_truck", taskId: TASK, toolCallId: "call-b" }]],
  );
});

test("without a Tool, the SDK reads no Task and offers nothing", async () => {
  const duale = await start();
  await duale.serve();
  await duale.sdk.close();
  assert.equal(duale.streams(), 0);
  assert.deepEqual(
    duale.sent().map(({ path }) => path),
    [TASKS],
  );
});

test("nothing is left running once the Tasks ended, so the process can end by itself", async () => {
  // Without a connection, whose timers belong to the runtime.
  const left = await timersLeft(async (running) => {
    const sdk = createMockSdk((task) => task.callTool("lookup_stock", { sku: "sku-1" }));
    let during = 0;
    sdk.tool(LOOKUP, () => {
      during = running();
      return "ran";
    });
    assert.equal(await (await sdk.ask("Look.")).result(), "ran");
    assert.ok(during > 0);
    await until(() => running() === 0);
  });
  assert.equal(left, 0);
});

// Closing

test("close() lets the running calls finish, and takes no new one and no new Task", async () => {
  const duale = await start();
  const { promise, resolve } = Promise.withResolvers<string>();
  let runs = 0;
  duale.sdk.tool(LOOKUP, () => {
    runs += 1;
    return promise;
  });
  await duale.serve();
  duale.call({ id: "running" });
  await until(() => runs === 1);

  const closing = duale.sdk.close();
  duale.call({ id: "new" });
  // Nobody would answer the calls of this Task.
  await assert.rejects(duale.serve("task-000000000002"), { name: "DualeAIConnectionError", retryable: false });
  await until(() => duale.readers() === 0);
  resolve("3 units");
  await closing;

  assert.equal(runs, 1);
  assert.deepEqual(duale.results, [{ type: "success", tool_call_id: "running", output: "3 units" }]);
  assert.deepEqual(duale.logged, []);
});

test("close() answers in the place of a function that does not finish", async () => {
  const duale = await start({ closeMs: 20 });
  const signals: AbortSignal[] = [];
  duale.sdk.tool(LOOKUP, (_input, { signal }) => {
    signals.push(signal);
    return new Promise(() => undefined);
  });
  await duale.serve();
  duale.call({});
  await until(() => signals.length === 1);
  await duale.sdk.close();
  const reason: unknown = signals[0]?.reason;
  assert.ok(reason instanceof DOMException && reason.name === "AbortError");
  assert.deepEqual(duale.results, [
    {
      type: "error",
      tool_call_id: "call-1",
      message: "AbortError: The SDK Tool Host stopped before this function ended.",
    },
  ]);
});
