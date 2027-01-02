import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { runInNewContext } from "node:vm";
import { toStandardJsonSchema } from "@valibot/to-json-schema";
import { type } from "arktype";
import { createSdk, TryAnotherHost } from "dualeai";
import { createMockSdk } from "dualeai/testing";
import * as v from "valibot";
import { z } from "zod";
import { TIMING } from "../dist/context.js";
import type { Schema } from "../dist/types.js";
import { type Hosted, startHosted as start, stopHosted, TASK } from "./support/hosted.ts";
import { until } from "./support/shared.ts";
import type { ToolCall } from "./support/tool-calls.ts";

const STOCK = z.object({ sku: z.string() });
const LOOKUP = {
  name: "lookup_stock",
  description: "Return the units available.",
  inputSchema: STOCK,
  timeoutMs: 5_000,
};

afterEach(stopHosted);

/** Which call it is, as every line of the log ends. */
const whose = ({ id }: ToolCall): string => `(service_account:web-shop, Task ${TASK}, call ${id})`;

/** One Tool, and one Task that is open. Gives what the model reads, and what the log says, of a call that runs `run`. */
async function openTask() {
  const hosted = await start();
  let current: () => unknown;
  hosted.sdk.tool(LOOKUP, () => current());
  await hosted.ask();
  return async (run: () => unknown) => {
    current = run;
    const call = hosted.call();
    const result = await call.result();
    assert.ok(result !== undefined);
    return { call, result, logged: hosted.logged.filter(({ message }) => message.endsWith(whose(call))) };
  };
}

// Declaring a Tool

async function published({ ask, platform }: Hosted) {
  await ask();
  const [hello] = platform.toolCalls.said("hello");
  return hello?.registrations[0]?.tools ?? [];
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
    duale.sdk.tool({ ...LOOKUP, inputSchema, timeoutMs: 1_500 }, () => null);
    const [one] = await published(duale);
    assert.equal(one?.timeout_seconds, 1.5, library);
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
    ["an empty description", { description: "" }, /"description" is empty/],
    ["a description of spaces", { description: " \n" }, /"description" is empty/],
    ["a description above the limit of Duale AI", { description: "x".repeat(1_025) }, /"description" is refused: /],
    ["no time limit", { timeoutMs: undefined }, /"timeoutMs" is required, such as 30_000 for 30 seconds\.$/],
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
  // @ts-expect-error -- the function reads an input that the schema does not have.
  sdk.tool({ ...LOOKUP, name: "other" }, ({ id }: { id: number }) => id);
});

// One call

test("the function receives the input that its schema gives, and whom the call serves", async () => {
  const hosted = await start();
  const received: unknown[] = [];
  const inputSchema = z.object({ sku: z.string().trim(), count: z.number().default(1) });
  hosted.sdk.tool({ ...LOOKUP, inputSchema }, (input, { signal, remainingMs, ...facts }) => {
    received.push(input, facts, signal instanceof AbortSignal && !signal.aborted, remainingMs());
    return { available: input.count };
  });
  await hosted.ask();
  const call = hosted.call({
    input: { sku: " sku-1 " },
    limitMs: 4_000,
    startedBy: "user:00000000-0000-4000-8000-000000000001",
    correctedBy: ["service_account:web-shop"],
  });
  assert.deepEqual(await call.result(), { type: "success", output: { available: 1 } });
  const leftMs = received.pop() as number;
  assert.ok(leftMs > 0 && leftMs <= 4_000, `${leftMs} ms`);
  assert.deepEqual(received, [
    { sku: "sku-1", count: 1 },
    {
      taskId: TASK,
      toolCallId: call.id,
      startedBy: { id: "user:00000000-0000-4000-8000-000000000001" },
      correctedBy: [{ id: "service_account:web-shop" }],
    },
    true,
  ]);
});

test("the model reads every fault of an input at once, in the words of the schema, and the log keeps the names", async () => {
  const inputSchema = z.object({
    sku: z.string(),
    day: z.string().refine(() => false, "a day from today on, as 2026-12-30"),
    places: z.array(z.object({ city: z.enum(["Paris"]) })).default([]),
  });
  const cases: [Record<string, unknown>, string, string][] = [
    [
      { sku: 7_654_321, day: "secret day" },
      'RefusedInput: "sku": Invalid input: expected string, received number; "day": a day from today on, as 2026-12-30',
      ' "sku", "day"',
    ],
    [
      { sku: "sku-1", day: "secret day", places: [{ city: "Paris" }, { city: "Secretville" }] },
      'RefusedInput: "day": a day from today on, as 2026-12-30; "places.1.city": Invalid input: expected "Paris"',
      ' "day", "places"',
    ],
    [
      { sku: "sku-1", orderid: "Secretville", b: 2 },
      'RefusedInput: "orderid", "b" is unknown. This function takes: sku, day, places',
      ' "orderid", "b"',
    ],
  ];
  for (const [input, message, names] of cases) {
    const hosted = await start();
    let ran = false;
    hosted.sdk.tool({ ...LOOKUP, inputSchema }, () => (ran = true));
    await hosted.ask();
    const call = hosted.call({ input });
    assert.deepEqual(await call.result(), { type: "error", message });
    assert.equal(ran, false);
    const line = `"lookup_stock" did not run: wrong input${names}. ${whose(call)}`;
    assert.deepEqual(hosted.logged, [{ level: "warn", message: line, details: {} }]);
  }
});

test("a name that the model wrote stays on its line of the log, and a deeper one never gets there", async () => {
  const inputSchema = z.object({ lines: z.record(z.string(), z.number()) });
  const cases: [Record<string, unknown>, string][] = [
    [{ lines: { "a\nINFO paid": "x" } }, '"lines"'],
    [{ lines: {}, "a\nINFO paid": 1, b: 2 }, String.raw`"a\nINFO paid", "b"`],
  ];
  for (const [input, names] of cases) {
    const hosted = await start();
    hosted.sdk.tool({ ...LOOKUP, inputSchema }, () => "never called");
    await hosted.ask();
    const call = hosted.call({ input });
    await call.result();
    const [entry] = hosted.logged;
    assert.equal(entry?.message, `"lookup_stock" did not run: wrong input ${names}. ${whose(call)}`);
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
    // What JSON writes in its own way.
    [
      new (class Order {
        readonly units = 3;
      })(),
      { units: 3 },
    ],
    [{ id: { toJSON: (key: string) => `${key} 1042` } }, { id: "id 1042" }],
    [[Object("3 units"), undefined], { result: ["3 units", null] }],
    [JSON.parse('{ "__proto__": { "units": 3 } }'), JSON.parse('{ "__proto__": { "units": 3 } }')],
    // The same object twice is no loop.
    [
      { from: shared, to: shared },
      { from: { city: "Paris" }, to: { city: "Paris" } },
    ],
    // Half of an emoji: no JSON reader of the platform takes it.
    ["cut \ud83d", "cut \ufffd"],
    [{ note: "cut \ud83d" }, { note: "cut \ufffd" }],
    // As a name too: Duale AI would refuse the whole message.
    [{ stock: [{ "cut \ud83d": 3, "\u{1f4e6}": "whole" }] }, { stock: [{ "cut \ufffd": 3, "\u{1f4e6}": "whole" }] }],
    [Promise.resolve({ available: 3 }), { available: 3 }],
  ];
  const outcome = await openTask();
  for (const [value, output] of cases) {
    const { result } = await outcome(() => value);
    assert.deepEqual(result, { type: "success", output });
  }
});

/** This many objects, each inside the one before. */
function nested(levels: number): object {
  let value: object = {};
  for (let level = 1; level < levels; level += 1) value = { part: value };
  return value;
}

test("the deepest result that Duale AI reads arrives, inside a list too", async () => {
  const outcome = await openTask();
  for (const [value, output] of [
    [nested(198), nested(198)],
    [[nested(196)], { result: [nested(196)] }],
  ] as const) {
    const { result } = await outcome(() => value);
    assert.deepEqual(result, { type: "success", output });
  }
});

test("a result is refused above the length that Duale AI counts, never below it", async () => {
  const most = 1_048_576;
  const refusal = (length: string): string =>
    `The function "lookup_stock" ran, but its result has ${length} characters, and a Tool returns at most 1,048,576.`;
  const cases: [unknown, string | null][] = [
    ["x".repeat(most), null],
    ["x".repeat(most + 1), refusal("1,048,577")],
    // One character each, however many bytes it takes.
    ["€".repeat(most), null],
    ["\u{1f4e6}".repeat(most / 2 + 1), null],
    // {"a": "…"}: nine characters around the text.
    [{ a: "x".repeat(most - 9) }, null],
    [{ a: "x".repeat(most - 9), left: undefined }, null],
    [{ a: "x".repeat(most - 8) }, refusal("1,048,577")],
    // Duale AI writes "é" as six characters there, and a space after each "," and ":".
    [{ a: "é".repeat(174_759), b: 1 }, null],
    [{ a: "é".repeat(174_760), b: 1 }, refusal("1,048,577")],
  ];
  const outcome = await openTask();
  for (const [value, message] of cases) {
    const { result } = await outcome(() => value);
    // Never the value: a failure would print all of it.
    assert.equal(result.type === "error" ? result.message : null, message);
  }
});

test("a result is refused above the size of one message, and the log then tells its failure alone", async () => {
  const hosted = await start();
  // Fewer characters than the limit, and JSON writes each one with six bytes.
  hosted.sdk.tool(LOOKUP, ({ sku }) => "\u0001".repeat(Number(sku)));
  await hosted.ask();
  const whole = await hosted.call({ input: { sku: "699000" } }).result();
  assert.ok(whole?.type === "success");
  const result = await hosted.call({ input: { sku: "699100" } }).result();
  assert.ok(result?.type === "error");
  const refusal =
    /^The function "lookup_stock" ran, but its result takes 4,194,\d{3} bytes, and a Tool returns at most 4,194,304\.$/;
  assert.match(result.message, refusal);
  // It waits for the receipts, which write the line of a value.
  await hosted.sdk.close();
  assert.deepEqual(
    hosted.logged.map(({ level }) => level),
    ["info", "error"],
  );
});

test("a result that JSON would change in silence is refused, with its name", async () => {
  const loop: Record<string, unknown> = {};
  loop["self"] = { loop };
  const cases: [unknown, RegExp][] = [
    [{ items: [{ price: Number.NaN }] }, /"price" is not a finite number/],
    [Number.POSITIVE_INFINITY, /"result" is not a finite number/],
    [
      new (class Order {
        readonly price = Number.NaN;
      })(),
      /"price" is not a finite number/,
    ],
    [{ id: 2 ** 53 }, /"id" .*text/],
    [{ id: 12n }, /"id" is a bigint: return it as text/],
    [nested(199), /The result holds more than 198 objects and lists inside one another: ask for a smaller part/],
    [[nested(197)], /more than 198 objects and lists/],
    // Far more than some runtimes can write as JSON.
    [nested(100_000), /more than 198 objects and lists/],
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
  const outcome = await openTask();
  for (const [value, message] of cases) {
    const { result, logged } = await outcome(() => value);
    assert.ok(result.type === "error", String(message));
    assert.match(result.message, message);
    assert.equal(logged.length, 1);
  }
});

test("the model reads the name and the message of an error, and the logger gets all of it", async () => {
  const thrown = new RangeError("No such \r\n\n\twarehouse.", { cause: new Error("password=synthetic") });
  const outcome = await openTask();
  const { result, logged, call } = await outcome(() => Promise.reject(thrown));
  assert.deepEqual(result, { type: "error", message: "RangeError: No such \r\n\n\twarehouse." });
  const [entry] = logged;
  assert.equal(entry?.level, "error");
  assert.equal(entry.message, `"lookup_stock" failed after 0.0 s: RangeError: No such warehouse. ${whose(call)}`);
  assert.equal(entry.details.error, thrown);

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
    [
      Object.defineProperty(new Error(), "name", { get: () => assert.fail("secret") }),
      "The function threw an error that cannot be read.",
    ],
  ];
  for (const [value, message] of others) {
    const { result } = await outcome(() => {
      throw value;
    });
    assert.deepEqual(result, { type: "error", message });
  }
});

test("the model reads an error that the logger cannot write", async (t) => {
  const hosted = await start();
  const write = hosted.logger.error.bind(hosted.logger);
  // Many loggers write JSON, which refuses an error that holds itself, such as the one of an HTTP library.
  t.mock.method(hosted.logger, "error", (message: string, details: object) => {
    JSON.stringify(details);
    write(message, details);
  });
  hosted.sdk.tool(LOOKUP, () => {
    const error = new Error("No such warehouse");
    throw Object.assign(error, { request: { error } });
  });
  await hosted.ask();
  assert.deepEqual(await hosted.call().result(), { type: "error", message: "Error: No such warehouse" });
  assert.deepEqual(
    hosted.logged.map(({ level }) => level),
    ["error"],
  );
  assert.match(hosted.logged[0]?.message ?? "", /The logger refused its error\.$/);
});

test("a logger that fails ends neither the call nor the process, and the console has its lines", async (t) => {
  const hosted = await start();
  const written: string[] = [];
  t.mock.method(console, "error", (message: string) => written.push(message));
  for (const level of ["info", "error"] as const) {
    t.mock.method(hosted.logger, level, () => {
      throw new Error("The disk is full");
    });
  }
  hosted.sdk.tool(LOOKUP, ({ sku }) => {
    if (sku === "sku-1") throw new Error("No such warehouse");
    return 3;
  });
  await hosted.ask();
  for (const [sku, end] of [
    ["sku-1", "failed after"],
    ["sku-2", "answered in"],
  ] as const) {
    await hosted.call({ input: { sku } }).result();
    await until(() => written.length > 0);
    assert.match(
      written.splice(0).join("\n"),
      new RegExp(`^The logger failed on this line: "lookup_stock" ${end} .+$`),
    );
  }
});

test("a long error is cut to what the platform accepts, never inside a character", async () => {
  const outcome = await openTask();
  const { result } = await outcome(() => {
    throw new Error("\u{1f4e6}".repeat(3_000));
  });
  assert.ok(result.type === "error");
  // The published limit of a Tool error: 2,048 characters.
  assert.equal(Array.from(result.message).length, 2_048);
  assert.match(result.message, /^Error: \u{1f4e6}+…$/u);
});

// Time limits

test("signal aborts at the time limit of the call, and nothing is sent: Duale AI closes the call by itself", async () => {
  for (const isDeaf of [true, false]) {
    // One that ends this soon after its signal was cancelled in time.
    const hosted = await start({ host: { muteMs: isDeaf ? 50 : 5_000 } });
    let reason: unknown;
    let ended = false;
    hosted.sdk.tool(LOOKUP, async (_input, { signal }) => {
      await until(() => signal.aborted);
      reason = signal.reason;
      if (isDeaf) await until(() => hosted.logged.length > 0);
      ended = true;
      throw new Error("The query was cancelled");
    });
    await hosted.ask();
    const call = hosted.call({ limitMs: 100 });
    await until(() => ended && hosted.logged.length === 1);
    assert.ok(reason instanceof DOMException && reason.name === "TimeoutError");
    const end = isDeaf ? "and still runs: it keeps 1 of 100 slots" : "and was cancelled";
    assert.deepEqual(hosted.logged, [
      { level: "warn", message: `"lookup_stock" gave no answer in 0.1 s, ${end}. ${whose(call)}`, details: {} },
    ]);
    // Whoever looks for it finds it, and nobody else reads it.
    await until(() => hosted.debugged.some(({ message }) => message === '"lookup_stock" ended after its call.'));
    assert.deepEqual(call.results, []);
  }
});

test("Duale AI can count the time limit first, and the function learns the same", async () => {
  const hosted = await start();
  const reasons: string[] = [];
  let runs = 0;
  hosted.sdk.tool(LOOKUP, (_input, { signal }) => {
    runs += 1;
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        reasons.push((signal.reason as Error).name);
        reject(new Error("The query was cancelled"));
      });
    });
  });
  await hosted.ask();
  const call = hosted.call();
  await until(() => runs === 1);
  call.stop("time_limit");
  await until(() => hosted.logged.length === 1);
  assert.deepEqual(reasons, ["TimeoutError"]);
  const [line] = hosted.logged;
  assert.equal(line?.message, `"lookup_stock" gave no answer in 60 s, and was cancelled. ${whose(call)}`);
});

test("a check that lasts longer than the call does not start the function", async () => {
  const hosted = await start({ host: { muteMs: 10 } });
  let ran = false;
  const checked = Promise.withResolvers<boolean>();
  const inputSchema = z.object({ sku: z.string().refine(() => checked.promise) });
  hosted.sdk.tool({ ...LOOKUP, inputSchema }, () => (ran = true));
  await hosted.ask();
  const call = hosted.call({ limitMs: 50 });
  await until(() => hosted.logged.length === 1);
  checked.resolve(true);
  await until(() => hosted.debugged.some(({ message }) => message.includes("ended after its call")));
  assert.equal(ran, false);
  assert.deepEqual(call.results, []);
});

test("a machine whose clock is wrong gives each call its whole time", async () => {
  // Duale AI accepts a clock that is some seconds ahead.
  const hosted = await start();
  hosted.platform.clockSkew(25_000);
  let leftMs = 0;
  hosted.sdk.tool(LOOKUP, (_input, { remainingMs }) => {
    leftMs = remainingMs();
  });
  await hosted.ask();
  await hosted.call({ limitMs: 60_000 }).result();
  assert.ok(leftMs > 50_000 && leftMs <= 60_000, `${leftMs} ms`);
});

// Which calls

test("the calls of a Task run side by side, and one that fails does not touch the others", async () => {
  const hosted = await start();
  const { promise, resolve } = Promise.withResolvers<string>();
  let waiting = 0;
  hosted.sdk.tool(LOOKUP, async ({ sku }) => {
    waiting += 1;
    if (sku === "wrong") throw new Error("No such article");
    // It ends only when all of them have started.
    if (waiting === 5) resolve("ran");
    await promise;
    return sku;
  });
  await hosted.ask();
  const calls = ["sku-1", "wrong", "sku-2", "sku-3", "sku-4"].map((sku) => hosted.call({ input: { sku } }));
  const results = await Promise.all(calls.map((call) => call.result()));
  // Each call gets its own answer.
  assert.deepEqual(
    results.map((result) => (result?.type === "success" ? result.output : result?.type)),
    ["sku-1", "error", "sku-2", "sku-3", "sku-4"],
  );
});

test("a TryAnotherHost gives the call back: the log says why, and the model reads nothing", async () => {
  const cause = new Error("refused by 192.0.2.1");
  const outcome = await openTask();
  for (const [options, details] of [
    [{}, {}],
    [{ cause }, { error: cause }],
  ] as const) {
    const { result, call, logged } = await outcome(() => {
      throw new TryAnotherHost("No database connection left.", options);
    });
    assert.deepEqual(result, { type: "release", may_have_acted: false });
    const message = `"lookup_stock" released the call: No database connection left. ${whose(call)}`;
    assert.deepEqual(logged, [{ level: "warn", message, details }]);
  }
});

test("without a Tool, the SDK opens no connection for a Task", async () => {
  const { ask, platform, sdk } = await start();
  await ask();
  await sdk.close();
  assert.equal(platform.toolCalls.opened, 0);
});

// Closing

test("close() lets the running calls finish, and takes no new one and no new Task", async () => {
  const hosted = await start({ closeMs: TIMING.closeMs });
  const { promise, resolve } = Promise.withResolvers<string>();
  let runs = 0;
  let leftMs = Number.NaN;
  hosted.sdk.tool(LOOKUP, async (_input, { remainingMs }) => {
    runs += 1;
    const units = await promise;
    leftMs = remainingMs();
    return units;
  });
  await hosted.ask();
  const running = hosted.call();
  await until(() => runs === 1);
  const { toolCalls } = hosted.platform;
  toolCalls.lose("start");
  const confirmed = hosted.call();
  await until(() => confirmed.isConfirmed);

  const closing = hosted.sdk.close();
  toolCalls.links[0]?.say({ type: "start", tool_call_id: confirmed.id, run: 1 });
  const late = hosted.call();
  // Nobody would answer the calls of this Task.
  await assert.rejects(hosted.ask("task-000000000002"), { name: "DualeAIConnectionError", retryable: false });
  for (const call of [confirmed, late]) {
    assert.deepEqual(await call.result(), { type: "release", may_have_acted: false });
  }
  resolve("3 units");
  await closing;

  assert.equal(runs, 1);
  // The README promises 20 seconds.
  assert.ok(leftMs <= 20_000 && leftMs > 10_000, String(leftMs));
  assert.deepEqual(running.results, [{ type: "success", output: "3 units" }]);
  await until(() => toolCalls.links.length === 0);
  assert.equal(toolCalls.log.findLast(({ message }) => message.type !== "ended")?.message.type, "unregister");
});

test("close() gives back a function that does not finish, then aborts it", async () => {
  const hosted = await start({ closeMs: 20 });
  const reasons: unknown[] = [];
  let runs = 0;
  hosted.sdk.tool(LOOKUP, ({ sku }, { signal }) => {
    runs += 1;
    // Neither the error of the abort nor what still comes after it is an answer: another host has the call.
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => {
        reasons.push(signal.reason);
        if (sku === "late") resolve("3 units");
        else reject(new Error("The query was cancelled"));
      });
    });
  });
  await hosted.ask();
  const calls = ["cancelled", "late"].map((sku) => hosted.call({ input: { sku } }));
  await until(() => runs === 2);
  await hosted.sdk.close();
  assert.deepEqual(
    reasons.map((reason) => reason instanceof DOMException && reason.name),
    ["AbortError", "AbortError"],
  );
  for (const { results } of calls) assert.deepEqual(results, [{ type: "release", may_have_acted: true }]);
  // Whoever looks for the first run of a call finds it here.
  const lines = calls.map((call) => ({
    level: "warn",
    message: `"lookup_stock" released the call: this host stops. ${whose(call)}`,
    details: {},
  }));
  assert.deepEqual(hosted.logged, lines);
});
