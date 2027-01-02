// CodSpeed benchmarks of what the SDK costs for each request, each Task and each call of a Tool. Run them with
// `make build test-bench`. CodSpeed keeps the CPU and memory signals: this file sets no threshold. Each benchmark checks
// what its fixed input gives, outside of what is measured.
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { withCodSpeed } from "@codspeed/tinybench-plugin";
import { createSdk, type DualeAISDK } from "dualeai";
import { createMockSdk } from "dualeai/testing";
import { Bench } from "tinybench";
import { z } from "zod";
import { Context, TIMING } from "../../dist/context.js";
import type { BridgeTaskCreateRequest, ToolHostResult } from "../../dist/models/bridge.types.js";
import { resultReader } from "../../dist/result-schema.js";
import { buildSdk } from "../../dist/sdk.js";
import { errorInLine, formatToolError } from "../../dist/tools/errors.js";
import { noToolHost } from "../../dist/tools/host.js";
import { resultMessage, toolSuccessOutput } from "../../dist/tools/serialization.js";
import { startHosted, stopHosted, TASK } from "../support/hosted.ts";
import { block, completed, type TaskEvent } from "../support/live-task.ts";
import { quiet } from "../support/shared.ts";
import { usualAnswers } from "../support/tool-calls.ts";

const bench = withCodSpeed(new Bench({ throws: true }));
/** `read` takes from what `work` gave the part that must equal `expected`. */
function measure<T>(name: string, work: () => T | Promise<T>, read: (given: T) => unknown, expected: unknown): void {
  let given: T | Promise<T>;
  bench.add(name, () => (given = work()), {
    afterAll: async () => {
      assert.deepEqual(read(await given), expected);
    },
  });
}

const OBJECTIVE = "Read the invoice and give its fields. ".repeat(30);
const Invoice = z.object({
  supplier: z.string().describe("Name of the supplier"),
  lines: z.array(z.object({ product: z.string(), quantity: z.number().int(), notes: z.array(z.string()) })),
});
const INVOICE = {
  supplier: "Acme",
  lines: Array.from({ length: 1_000 }, (_, index) => ({
    product: `part-${index}`,
    quantity: index,
    notes: ["fragile", "dry"],
  })),
};

// The requests. The platform runs in this process too, so its own work is in these figures

const { sdk: host, platform } = await startHosted({ host: TIMING.host });
const { token, endpoint, trustedRootsFile, toolCalls } = platform;
const site = { token, endpoint, trustedRootsFile };
const kept = createSdk(site);

/** Whether the last Task that the platform got is this one. */
const hasArrived = ({ taskId }: { readonly taskId: string }): boolean =>
  (platform.received.at(-1)?.body as BridgeTaskCreateRequest).task_id === taskId;

measure(
  "options of an SDK",
  () => createSdk({ ...site, agentId: "invoice-review" }),
  (sdk) => typeof sdk.ask,
  "function",
);
measure("hand a Task over", () => kept.ask(OBJECTIVE), hasArrived, true);
measure(
  "hand a Task over, with an SDK for each request",
  async () => {
    await using sdk = createSdk(site);
    return await sdk.ask(OBJECTIVE);
  },
  hasArrived,
  true,
);

// What a Task gives, read from memory

/** An SDK whose Task is over. Its events come seven at a time, as from a network. */
function recorded(events: readonly TaskEvent[]): DualeAISDK {
  const blocks = events.map(block);
  const chunks = Array.from({ length: Math.ceil(blocks.length / 7) }, (_, index) =>
    new TextEncoder().encode(blocks.slice(7 * index, 7 * index + 7).join("")),
  );
  const body = () => {
    const left = chunks.values();
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        await turn();
        const { value, done } = left.next();
        if (done === true) controller.close();
        else controller.enqueue(value);
      },
    });
  };
  const unused = () => assert.fail("This request is no part of a benchmark");
  const transport = {
    send: () => Promise.resolve(new Response(body())),
    put: unused,
    prepare: unused,
    close: () => undefined,
  };
  return buildSdk(new Context({ transport, log: quiet, timing: { ...TIMING, stepMs: 0 } }), noToolHost());
}

const WORDS = Array.from({ length: 1_000 }, (_, index) => `word-${index} `);
const TEXT = WORDS.join("");
const written = recorded([
  ...WORDS.map((delta, sequence) => ({ type: "content.delta", delta, generation: 1, sequence })),
  completed(TEXT, null),
]).openTask("order-1042");
const invoiced = recorded([completed(null, INVOICE)]).openTask("order-1042", { result: Invoice });

measure(
  "text in many pieces",
  async () => {
    let last = "";
    for await (const step of written.streamText()) last = step;
    return last;
  },
  (last) => last,
  TEXT,
);
measure(
  "page that shows a text in many pieces",
  async () => (await written.toResponse()).text(),
  (page) => page.includes(JSON.stringify(TEXT)),
  true,
);
measure(
  "large result",
  () => invoiced.result(),
  (result) => result,
  INVOICE,
);
measure(
  "schema of a result",
  () => resultReader(Invoice),
  ({ isText }) => isText,
  false,
);

// The Tools

const ORDER = {
  name: "order_parts",
  description: "Orders parts, and gives the number of the order.",
  inputSchema: z.object({ lines: z.array(z.object({ product: z.string(), quantity: z.number().int() })) }),
  timeoutMs: 60_000,
};
const PARTS = { lines: INVOICE.lines.slice(0, 25).map(({ product, quantity }) => ({ product, quantity })) };
const ORDERED = { order: "order-1042" };
const PRODUCTS = Array.from({ length: 300 }, (_, id) => ({ id, name: `Pièce n° ${id}`, price: id / 4, note: null }));
/** What a gateway gives in place of an answer, and what a function then throws. */
const GATEWAY = new Error(`HTTP 502\n${"        <div class='row'>The server is busy.</div>\n\n".repeat(400)}`);

function declared() {
  const mock = createMockSdk(() => null);
  mock.tool(ORDER, () => ORDERED);
  return mock;
}
const mock = declared();
measure(
  "declaration of a Tool",
  () => declared().tools,
  (tools) => tools.map(({ name }) => name),
  [ORDER.name],
);
measure(
  "call of a Tool",
  () => mock.callTool(ORDER.name, PARTS),
  (output) => output,
  ORDERED,
);
measure(
  "large result of a Tool",
  () => {
    const result = { type: "success", output: toolSuccessOutput(PRODUCTS) } as const;
    return resultMessage(ORDER.name, { type: "result", tool_call_id: "c".repeat(64), run: 1, result });
  },
  (bytes) => (JSON.parse(new TextDecoder().decode(bytes)) as ToolHostResult).result,
  { type: "success", output: { result: PRODUCTS } },
);
measure(
  "long error of a Tool",
  () => [formatToolError(GATEWAY), errorInLine(GATEWAY)],
  (texts) => texts.map((text) => text.slice(0, "Error: HTTP 502".length)),
  ["Error: HTTP 502", "Error: HTTP 502"],
);

// With their encryption, and the work of the platform

host.tool(ORDER, () => ORDERED);
await host.ask("Work.", { taskId: TASK });
const AT_ONCE = 10;
measure(
  "calls of the Tools of a host",
  () => {
    const { promise, resolve } = Promise.withResolvers<unknown[]>();
    const outputs: unknown[] = [];
    toolCalls.answer = (message, link) => {
      if (message.type === "result" && outputs.push(message.result) === AT_ONCE) resolve(outputs);
      return usualAnswers(message, link);
    };
    for (let index = 0; index < AT_ONCE; index += 1) toolCalls.call(TASK, { tool: ORDER.name, input: PARTS });
    return promise;
  },
  (outputs) => outputs,
  Array(AT_ONCE).fill({ type: "success", output: ORDERED }),
);

await bench.run();
console.table(bench.table());
await kept.close();
await stopHosted();
