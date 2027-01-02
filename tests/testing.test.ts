import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BusinessError,
  DualeAIAuthError,
  DualeAIConnectionError,
  type DualeAISDK,
  type JsonSchema,
  LibraryUploadError,
  ResultValidationError,
  TaskFailedError,
  TaskStoppedError,
  TryAnotherHost,
} from "dualeai";
import { createMockSdk, type MockTask } from "dualeai/testing";
import { z } from "zod";
import { block, completed, LiveTask, timestamp } from "./support/live-task.ts";
import { startPlatform, TASKS } from "./support/platform.ts";
import { problem, quickSdk, timersLeft } from "./support/shared.ts";

const Shipping = z.object({ canShip: z.boolean(), reason: z.string() });

/** The result of one Task, given or thrown. */
const resultOf = async (agent: (task: MockTask) => unknown) => (await createMockSdk(agent).ask("Work.")).result();

function declareStock(sdk: DualeAISDK, count: (sku: string, taskId: string) => unknown) {
  sdk.tool(
    {
      name: "lookup_stock",
      description: "Return the units available for one product.",
      inputSchema: z.object({ sku: z.string() }),
      timeoutMs: 60_000,
    },
    ({ sku }, { taskId }) => count(sku, taskId),
  );
}

/** What a customer writes: one Task that calls a Tool, then one that fails. The mock and the platform must agree on it. */
async function scenario(given: DualeAISDK) {
  await using sdk = given;
  /** What Duale AI records of a Task: its status, why it failed, and its cost. */
  const recorded = async (taskId: string) => {
    const outcome = await sdk.openTask(taskId).status();
    return [outcome?.status, outcome?.errorCode, await sdk.openTask(taskId).llmCost()];
  };
  let during: unknown;
  declareStock(sdk, async (sku, taskId) => {
    during = await recorded(taskId);
    return { sku, available: 8 };
  });
  const task = await sdk.ask("Can we ship 12 units of sku-1?", { taskId: "order-1042", result: Shipping });
  assert.deepEqual(await task.result(), { canShip: false, reason: "8 left" });
  assert.deepEqual(during, ["running", null, { byCurrency: { USD: 0.1 } }]);
  assert.deepEqual(await recorded("order-1042"), ["completed", null, { byCurrency: { USD: 0.3 } }]);
  const other = await sdk.ask("Can we ship 3?", { taskId: "order-1043" });
  await assert.rejects(other.result(), (error) => {
    assert.ok(error instanceof TaskFailedError);
    const { code, retryable, taskId } = error;
    assert.deepEqual([code, retryable, taskId], ["BILLING_LIMIT_EXCEEDED", false, "order-1043"]);
    return true;
  });
  assert.deepEqual(await recorded("order-1043"), ["failed", "BILLING_LIMIT_EXCEEDED", null]);
}

describe("one scenario", () => {
  it("runs on the mock", () =>
    scenario(
      createMockSdk(async (task) => {
        if (task.taskId === "order-1043") task.fail("BILLING_LIMIT_EXCEEDED");
        task.addLlmCost("USD", 0.1);
        const { available } = await task.callTool<{ available: number }>("lookup_stock", { sku: "sku-1" });
        task.addLlmCost("USD", 0.2);
        return { canShip: available >= 12, reason: `${available} left` };
      }),
    ));

  it("runs through the encrypted connection, on a machine whose clock is more ahead than the call lasts", async () => {
    const platform = await startPlatform();
    try {
      // Duale AI accepts a clock that is at most 30 seconds ahead.
      platform.clockSkew(20_000);
      const task = new LiveTask();
      let read: unknown;
      platform.on("http-bridge", "POST", TASKS, ({ body }) => {
        const { task_id: taskId } = body as { task_id: string };
        if (taskId === "order-1042") {
          const call = platform.toolCalls.call(taskId, { limitMs: 5_000 });
          void call.result().then((result) => {
            read = result;
            task.send(completed(null, { canShip: false, reason: "8 left" }));
          });
        }
        return { status: 202 };
      });
      platform.on("http-bridge", "GET", `${TASKS}/order-1042`, () => task.answer);
      const data = { ...problem(429, "BILLING_LIMIT_EXCEEDED", "Reload the wallet."), retryable: false };
      const failed = block({ type: "task.error", timestamp, data }, 0);
      platform.on("http-bridge", "GET", `${TASKS}/order-1043`, () => ({ events: [failed] }));
      const running = { status: "running", public_error_code: null, started_at: timestamp, ended_at: null };
      const ended = { ...running, status: "completed", ended_at: timestamp };
      const refused = { ...ended, status: "failed", public_error_code: "BILLING_LIMIT_EXCEEDED", started_at: null };
      // The SDK reads neither of these two.
      const unread = { task_time_seconds: null, observed_at: timestamp };
      platform.on("analytics", "GET", /\/tasks\/order-1042\/status/, () => {
        return { status: 200, json: { ...(read === undefined ? running : ended), ...unread } };
      });
      platform.on("analytics", "GET", /\/tasks\/order-1043\/status/, () => ({
        status: 200,
        json: { ...refused, ...unread },
      }));
      platform.on("analytics", "POST", /\/task-llm-costs$/, ({ body }) => {
        const [asked] = (body as { tasks: { task_id: string }[] }).tasks;
        const cost = { currency: "USD", total_cost: read === undefined ? 0.1 : 0.3, categories: [] };
        const entry =
          asked?.task_id === "order-1042"
            ? { result: "found", task: asked, cost_by_currency: [cost] }
            : { result: "not_found", task: asked };
        return { status: 200, json: { tasks: [entry] } };
      });
      await scenario(quickSdk(platform, {}));
      assert.deepEqual(read, { type: "success", output: { sku: "sku-1", available: 8 } });
    } finally {
      await platform.stop();
    }
  });
});

describe("what the function returns", () => {
  it("is the text of the Task", async () => {
    assert.equal(await resultOf(() => "Five questions."), "Five questions.");
  });

  it("goes through the schema of the request: an object, a list, a single value", async () => {
    const supplier = {
      type: "object",
      properties: { supplier: { type: "string" }, days: { type: "number", default: 7 } },
      required: ["supplier"],
      additionalProperties: false,
    };
    for (const [result, value] of [
      [Shipping, { canShip: true, reason: "8 left" }],
      [z.array(z.number()), [1, 2]],
      [z.number(), 7],
      [z.string().regex(/^[a-z]+$/i), "ABC"],
      [supplier, { supplier: "B" }],
      [{ anyOf: [supplier, { type: "null" }] }, { supplier: "B" }],
      [z.object({ value: z.number(), currency: z.string() }).nullable(), { value: 5, currency: "EUR" }],
      [z.strictObject({ value: z.number().nullable() }), { value: 5 }],
      [{ type: "array", items: { type: "string" } }, ["A", "B"]],
    ] as [JsonSchema, unknown][]) {
      const task = await createMockSdk(() => value).ask("Work.", { result });
      assert.deepEqual(await task.result(), value);
    }
  });

  it("travels as JSON, as the answer of a model does", async () => {
    const sdk = createMockSdk(() => ({ at: new Date(0), nothing: undefined }));
    const task = await sdk.ask("When?", { result: { type: "object" } });
    assert.deepEqual(await task.result(), { at: "1970-01-01T00:00:00.000Z" });
  });

  it("meets the check of the SDK for a rule that JSON Schema cannot say", async () => {
    const Short = Shipping.refine(({ reason }) => reason.length < 10, { path: ["reason"], error: "Too long" });
    const value = { canShip: true, reason: "8 units left" };
    const sdk = createMockSdk(() => value);
    const task = await sdk.ask("Can we ship?", { taskId: "order-1042", result: Short });
    await assert.rejects(task.result(), (error) => {
      assert.ok(error instanceof ResultValidationError);
      assert.deepEqual(error.issues, [{ path: ["reason"], message: "Too long" }]);
      assert.deepEqual(error.result, value);
      assert.equal(error.taskId, "order-1042");
      return true;
    });
    // As the real SDK: only the request says what Duale AI checks.
    assert.deepEqual(await sdk.openTask("order-1042", { result: { type: "array" } }).result(), value);
  });

  it("is refused by the schema when it is no object", async () => {
    const Optional = z.object({ days: z.number().optional() });
    const task = await createMockSdk(() => "seven").ask("When?", { result: Optional });
    await assert.rejects(task.result(), ResultValidationError);
  });

  it("must be there, and must be text when the request asks for text", async () => {
    await assert.rejects(
      resultOf(() => undefined),
      /returned nothing/,
    );
    await assert.rejects(
      resultOf(() => ({ canShip: true })),
      /return a string/,
    );
  });
});

describe("what the function receives", () => {
  it("says what the request says", async () => {
    const seen: MockTask[] = [];
    const sdk = createMockSdk((task) => {
      seen.push(task);
      return "Read.";
    });
    const files = [{ data: new Blob(["Clause 1"]), filename: "2026.txt", description: "Proposed contract" }];
    await (await sdk.ask("Which clauses changed?", { taskId: "contract-1", files })).result();
    const [task] = seen;
    assert.equal(task?.taskId, "contract-1");
    assert.equal(task.parentTaskId, null);
    assert.equal(task.objective, "Which clauses changed?");
    assert.deepEqual(task.files, [{ filename: "2026.txt", description: "Proposed contract" }]);
  });

  it("names the earlier Task after next(), which keeps the schema", async () => {
    const parents: (string | null)[] = [];
    const sdk = createMockSdk(({ parentTaskId }) => {
      parents.push(parentTaskId);
      return { canShip: parentTaskId !== null, reason: "8 left" };
    });
    const first = await sdk.ask("Can we ship 12?", { taskId: "order-1042", result: Shipping });
    assert.equal((await first.result()).canShip, false);
    const second = await first.next("And 3?");
    assert.equal((await second.result()).canShip, true);
    assert.deepEqual(parents, [null, "order-1042"]);
  });

  it("writes live text, whole at each step, then the final text", async () => {
    const read = Promise.withResolvers<undefined>();
    const sdk = createMockSdk(async (task) => {
      task.write("Hel");
      await read.promise;
      task.write("lo");
      return "Hello!";
    });
    const task = await sdk.ask("Greet.", { streaming: true });
    const steps: string[] = [];
    for await (const text of task.streamText()) {
      steps.push(text);
      read.resolve(undefined);
    }
    assert.equal(steps[0], "Hel");
    assert.equal(steps.at(-1), "Hello!");
    assert.ok(steps.every((text) => ["Hel", "Hello", "Hello!"].includes(text)));
  });

  it("writes live text after next(), as the earlier Task did", async () => {
    const answer = Promise.withResolvers<string>();
    const sdk = createMockSdk((task) => {
      task.write("Hel");
      return task.parentTaskId === null ? "Hi." : answer.promise;
    });
    const first = await sdk.ask("Greet.", { streaming: true });
    const steps = (await first.next("Again.")).streamText();
    const step = steps.next();
    setTimeout(answer.resolve, 50, "Hello!");
    assert.equal((await step).value, "Hel");
    await steps.return();
  });

  it("writes nothing when the request does not ask for live text", async () => {
    const answer = Promise.withResolvers<string>();
    const sdk = createMockSdk((task) => {
      task.write("Hel");
      return answer.promise;
    });
    const firstStep = async (streaming: boolean) => {
      const task = await sdk.ask("Greet.", { streaming });
      return (await task.streamText().next()).value;
    };
    // Both go at the same pace: what reaches the second one would have reached the first one before.
    const [silent, live] = [firstStep(false), firstStep(true)];
    assert.equal(await live, "Hel");
    answer.resolve("Hello!");
    assert.equal(await silent, "Hello!");
  });
});

describe("how the function ends the Task", () => {
  it("fails it with a code of Duale AI", async () => {
    const facts = async (code: string) => {
      const error: unknown = await resultOf((task) => task.fail(code)).catch((thrown: unknown) => thrown);
      assert.ok(error instanceof TaskFailedError);
      return { code: error.code, retryable: error.retryable };
    };
    assert.deepEqual(await facts("BILLING_LIMIT_EXCEEDED"), { code: "BILLING_LIMIT_EXCEEDED", retryable: false });
    assert.deepEqual(await facts("LLM_PROVIDERS_UNAVAILABLE"), { code: "LLM_PROVIDERS_UNAVAILABLE", retryable: true });
  });

  it("stops it, with a cause and a reason", async () => {
    await assert.rejects(
      resultOf((task) => task.stop("wallet_empty", "The wallet is empty")),
      (error) => {
        assert.ok(error instanceof TaskStoppedError);
        assert.equal(error.cause, "wallet_empty");
        assert.equal(error.reason, "The wallet is empty");
        return true;
      },
    );
  });

  it("loses the connection for good, even while the SDK serves Tools", async () => {
    const sdk = createMockSdk((task) => task.disconnect());
    declareStock(sdk, () => 8);
    const task = await sdk.ask("Can we ship?", { taskId: "order-1042" });
    const again = () => sdk.ask("Can we ship?", { taskId: "order-1042" });
    for (const call of [() => task.result(), () => task.status(), () => task.llmCost(), again]) {
      await assert.rejects(call, (error) => {
        assert.ok(error instanceof DualeAIConnectionError);
        assert.equal(error.taskId, "order-1042");
        assert.equal(error.retryable, true);
        return true;
      });
    }
  });

  it("throws its own error out of the SDK, unchanged", async () => {
    const fault = new RangeError("The test is wrong");
    const agent = () => {
      throw fault;
    };
    const same = (error: unknown) => error === fault;
    await assert.rejects(resultOf(agent), same);
    const sdk = createMockSdk(async (task) => {
      task.write("Hel");
      await Promise.resolve();
      return agent();
    });
    const task = await sdk.ask("Greet.", { streaming: true });
    await assert.rejects(async () => {
      for await (const text of task.streamText()) assert.equal(text, "Hel");
    }, same);
    await assert.rejects(task.status(), same);
    await assert.rejects(task.llmCost(), same);
    // While somebody already waits for the result.
    const gate = Promise.withResolvers<undefined>();
    const late = await createMockSdk(() => gate.promise.then(agent)).ask("Greet.");
    const result = late.result({ signal: AbortSignal.timeout(5_000) });
    assert.equal((await late.status())?.status, "running");
    gate.resolve(undefined);
    await assert.rejects(result, same);
  });

  it("cannot say what Duale AI never says", async () => {
    await assert.rejects(
      resultOf((task) => task.stop("wallet_empty", "")),
      /never sends[^]*reason/,
    );
    await assert.rejects(
      resultOf((task) => task.fail("NO_SUCH_CODE")),
      /no error code "NO_SUCH_CODE"/,
    );
    for (const [currency, amount, says] of [
      ["usd", 0.42, /never gives such a cost[^]*"currency"/],
      ["USD", -0.42, /never gives such a cost[^]*"amount"/],
      ["USD", Number.NaN, /never gives such a cost[^]*"amount"/],
    ] as const) {
      const cost = resultOf((task) => {
        task.addLlmCost(currency, amount);
        return "Done.";
      });
      await assert.rejects(cost, { name: "TypeError", message: says });
    }
  });
});

describe("status()", () => {
  /** One Task, once `result()` gave its result or threw. */
  const over = async (agent: (task: MockTask) => unknown) => {
    const task = await createMockSdk(agent).ask("Work.");
    await task.result().catch(() => undefined);
    return task;
  };

  it("says that a Task runs, then how it ended, with its times", async () => {
    const answer = Promise.withResolvers<string>();
    const before = Date.now();
    const task = await createMockSdk(() => answer.promise).ask("Work.");
    const running = await task.status();
    assert.ok(running?.startedAt);
    const { startedAt } = running;
    assert.deepEqual(running, { status: "running", errorCode: null, startedAt, endedAt: null });
    answer.resolve("Done.");
    await task.result();
    const ended = await task.status();
    assert.ok(ended?.endedAt);
    const { endedAt } = ended;
    assert.deepEqual(ended, { status: "completed", errorCode: null, startedAt, endedAt });
    const times = [before, startedAt, endedAt, Date.now()].map(Number);
    assert.ok(
      times.every((time, index) => index === 0 || time >= (times[index - 1] ?? 0)),
      String(times),
    );
  });

  it("says why a Task failed, and nothing of why it stopped", async () => {
    const failed = await (await over((task) => task.fail("TASK_DEADLINE_EXCEEDED"))).status();
    assert.deepEqual([failed?.status, failed?.errorCode], ["failed", "TASK_DEADLINE_EXCEEDED"]);
    assert.ok(failed?.startedAt instanceof Date && failed.endedAt instanceof Date);
    const stopped = await (await over((task) => task.stop("wallet_empty", "The wallet is empty"))).status();
    assert.deepEqual([stopped?.status, stopped?.errorCode], ["stopped", null]);
    assert.ok(stopped?.startedAt instanceof Date && stopped.endedAt instanceof Date);
  });

  it("gives no start to a Task that was refused before it started, which has no cost", async () => {
    const sdk = createMockSdk(() => "Done.");
    for (const [code, task] of [
      ["BILLING_LIMIT_EXCEEDED", await over((task) => task.fail("BILLING_LIMIT_EXCEEDED"))],
      ["PARENT_TASK_NOT_FOUND", await over((task) => task.fail("PARENT_TASK_NOT_FOUND"))],
      // Nobody asked for the Task that this one continues.
      ["PARENT_TASK_UNAVAILABLE", await sdk.openTask("order-1042").next("And then?")],
    ] as const) {
      const outcome = await task.status();
      assert.ok(outcome?.endedAt instanceof Date);
      const { endedAt } = outcome;
      assert.deepEqual(outcome, { status: "failed", errorCode: code, startedAt: null, endedAt });
      assert.equal(await task.llmCost(), null);
    }
  });

  it("gives null for a Task that nobody asked for", async () => {
    const sdk = createMockSdk(() => "Done.");
    await sdk.ask("Work.", { taskId: "order-1042" });
    assert.equal(await sdk.openTask("order-1043").status(), null);
  });
});

describe("llmCost()", () => {
  it("adds what the function gives in each currency, also after the end of the Task", async () => {
    let played: MockTask | undefined;
    const sdk = createMockSdk((task) => {
      played = task;
      task.addLlmCost("USD", 0.1);
      task.addLlmCost("EUR", 0.000104);
      // Duale AI counts whole millionths, and this rounds to none.
      task.addLlmCost("EUR", 0.0000004);
      task.addLlmCost("USD", 0.2);
      return "Done.";
    });
    const task = await sdk.ask("Work.");
    await task.result();
    assert.deepEqual(await task.llmCost(), { byCurrency: { EUR: 0.000104, USD: 0.3 } });
    // The memory of the Agent learns from it.
    played?.addLlmCost("USD", 0.05);
    // Duale AI gives the currencies in alphabetical order.
    assert.deepEqual(Object.entries((await task.llmCost())?.byCurrency ?? {}), [
      ["EUR", 0.000104],
      ["USD", 0.35],
    ]);
  });

  it("gives the Task that continues another a cost of its own, and none is known", async () => {
    const sdk = createMockSdk((task) => {
      if (task.parentTaskId === null) task.addLlmCost("USD", 0.42);
      return "Done.";
    });
    const following = await (await sdk.ask("Work.")).next("And then?");
    await following.result();
    assert.deepEqual(await following.llmCost(), { byCurrency: {} });
  });

  it("gives null for a Task that nobody asked for", async () => {
    const sdk = createMockSdk(() => "Done.");
    await sdk.ask("Work.", { taskId: "order-1042" });
    assert.equal(await sdk.openTask("order-1043").llmCost(), null);
  });
});

describe("callTool()", () => {
  /** What the model would read of one call. */
  const read = async (input: object, count: Parameters<typeof declareStock>[1]) => {
    let answer: unknown;
    const sdk = createMockSdk(async (task) => {
      answer = await task.callTool("lookup_stock", input).catch((error: unknown) => error);
      return "Done.";
    });
    declareStock(sdk, count);
    await (await sdk.ask("Look.", { taskId: "order-1042" })).result();
    return answer;
  };

  it("runs the declared function, and gives what the model would read", async () => {
    const calls: string[][] = [];
    const answer = await read({ sku: "sku-1" }, (sku, taskId) => {
      calls.push([sku, taskId]);
      return { available: 8, at: new Date(0) };
    });
    assert.deepEqual(calls, [["sku-1", "order-1042"]]);
    assert.deepEqual(answer, { available: 8, at: "1970-01-01T00:00:00.000Z" });
  });

  it("throws the text that the model would read when the function fails", async () => {
    const answer = await read({ sku: "sku-1" }, () => {
      throw new RangeError("Only 3 units are left", { cause: "a password" });
    });
    assert.ok(answer instanceof Error);
    assert.equal(answer.message, "RangeError: Only 3 units are left");
  });

  it("checks the input before it calls the function", async () => {
    const answer = await read({ sku: 1 }, () => assert.fail("The function ran."));
    assert.ok(answer instanceof Error);
    assert.equal(answer.message, 'RefusedInput: "sku": Invalid input: expected string, received number');
  });

  it("refuses a Tool that this SDK does not declare, and names those that it does", async () => {
    const sdk = createMockSdk((task) => task.callTool("lookup_stocks", {}));
    declareStock(sdk, () => 8);
    await assert.rejects((await sdk.ask("Look.")).result(), /"lookup_stocks".*lookup_stock\./);
  });
});

describe("the Tools without an Agent", () => {
  const lookup = {
    name: "lookup_stock",
    description: "Return the units available for one product.",
    inputSchema: z.object({ sku: z.string() }),
    timeoutMs: 60_000,
  };

  it("run by hand, for the Task and the person that the test names", async () => {
    const sdk = createMockSdk();
    const starters: string[] = [];
    const taskIds: string[] = [];
    sdk.tool(lookup, ({ sku }, { startedBy, taskId }) => {
      starters.push(startedBy.id);
      taskIds.push(taskId);
      return { sku, at: new Date(0), places: [undefined] };
    });
    // A model writes JSON, which has no such field.
    const input = { sku: "sku-1", count: undefined };
    const answer = await sdk.callTool<{ sku: string; at: string; places: null[] }>("lookup_stock", input);
    assert.deepEqual(answer, { sku: "sku-1", at: "1970-01-01T00:00:00.000Z", places: [null] });
    const startedBy = { id: "user:00000000-0000-4000-8000-000000000001" };
    await sdk.callTool("lookup_stock", input, { startedBy });
    await sdk.callTool("lookup_stock", input, { taskId: "order-1042" });
    const account = "service_account:mock-account";
    assert.deepEqual(starters, [account, startedBy.id, account]);
    // A new one for each call that names none.
    assert.equal(taskIds.pop(), "order-1042");
    assert.equal(new Set(taskIds).size, 2);
    await assert.rejects(sdk.callTool("lookup_stock", input, { taskId: "order 1042" }), {
      name: "TypeError",
      message: 'callTool() takes a "taskId" of 10 to 128 letters, digits, "_" or "-".',
    });
  });

  it("are there to read, as the model reads them", () => {
    const sdk = createMockSdk();
    assert.deepEqual(sdk.tools, []);
    sdk.tool(lookup, () => 8);
    const parameters = {
      type: "object",
      properties: { sku: { type: "string" } },
      required: ["sku"],
      additionalProperties: false,
    };
    assert.deepEqual(sdk.tools, [{ name: lookup.name, description: lookup.description, parameters }]);
  });

  it("give the error of the function as the cause, and a TryAnotherHost as it is", async () => {
    const sdk = createMockSdk();
    const [fault, moves] = [new RangeError("Only 3 units are left"), new TryAnotherHost("The disk is full")];
    sdk.tool(lookup, ({ sku }) => {
      throw sku === "sku-1" ? fault : moves;
    });
    await assert.rejects(sdk.callTool("lookup_stock", { sku: "sku-1" }), (error) => {
      assert.ok(error instanceof Error);
      assert.deepEqual([error.message, error.cause], ["RangeError: Only 3 units are left", fault]);
      return true;
    });
    await assert.rejects(sdk.callTool("lookup_stock", { sku: "sku-2" }), (error) => error === moves);
  });

  it("refuse a result that Duale AI refuses", async () => {
    const sdk = createMockSdk();
    sdk.tool(lookup, () => "x".repeat(1_048_577));
    await assert.rejects(sdk.callTool("lookup_stock", { sku: "sku-1" }), {
      message:
        'The function "lookup_stock" ran, but its result has 1,048,577 characters, and a Tool returns at most 1,048,576.',
    });
  });

  it("end at their time limit, and the signal of the function says so", async () => {
    const sdk = createMockSdk();
    const reasons: unknown[] = [];
    sdk.tool({ ...lookup, timeoutMs: 500 }, async (_input, { signal, remainingMs }) => {
      assert.ok(remainingMs() <= 500);
      await new Promise((resolve) => {
        signal.addEventListener("abort", resolve);
      });
      reasons.push(signal.reason);
    });
    await assert.rejects(sdk.callTool("lookup_stock", { sku: "sku-1" }), {
      message: "TimeoutError: The function gave no answer in time.",
    });
    assert.ok(reasons[0] instanceof DOMException && reasons[0].name === "TimeoutError");
  });

  it("are served until close(), and nothing else runs", async () => {
    const sdk = createMockSdk();
    await assert.rejects(sdk.serveTools(), { name: "ConfigurationError", message: /no Tool to serve/ });
    const answer = Promise.withResolvers<number>();
    sdk.tool(lookup, () => answer.promise);
    const serving = sdk.serveTools();
    assert.throws(() => sdk.tool({ ...lookup, name: "other" }, () => 8), /declared after serveTools\(\)/);
    await assert.rejects(sdk.ask("Look."), /This createMockSdk\(\) has no Agent/);
    const running = sdk.callTool("lookup_stock", { sku: "sku-1" });
    const closing = sdk.close();
    await serving;
    answer.resolve(8);
    assert.deepEqual(await running, { result: 8 });
    await closing;
    await assert.rejects(sdk.serveTools(), DualeAIConnectionError);
  });
});

describe("the rest of the SDK, in memory", () => {
  it("starts one Task for one Task ID, even when the request changes", async () => {
    let runs = 0;
    const sdk = createMockSdk(({ objective }) => `${++runs}: ${objective}`);
    await sdk.ask("First.", { taskId: "order-1042" });
    assert.equal(await (await sdk.ask("Second.", { taskId: "order-1042" })).result(), "1: First.");
    assert.equal(await sdk.openTask("order-1042").result(), "1: First.");
  });

  it("waits for a Task that nobody asked for, until the caller gives up", async () => {
    await using sdk = createMockSdk(() => "Done.");
    const task = sdk.openTask("order-1042");
    const left = new AbortController();
    const reason = new Error("The visitor left");
    const leaves = assert.rejects(task.result({ signal: left.signal }), (error) => error === reason);
    assert.equal((await task.stop("Wrong list")).taskId, "order-1042");
    const page = await task.toResponse();
    assert.equal(page.status, 200);
    await page.body?.cancel();
    left.abort(reason);
    await leaves;
    const closes = assert.rejects(task.result(), DualeAIConnectionError);
    await sdk.close();
    await closes;
  });

  it("reads a Task that was opened before it was asked for", async () => {
    const sdk = createMockSdk(() => "Done.");
    const early = sdk.openTask("order-1042").result();
    await sdk.ask("Work.", { taskId: "order-1042" });
    assert.equal(await early, "Done.");
  });

  it("fails a Task that continues one that nobody asked for", async () => {
    const sdk = createMockSdk(() => assert.fail("The function ran."));
    const task = await sdk.openTask("order-1042").next("And then?");
    await assert.rejects(task.result(), (error) => {
      assert.ok(error instanceof TaskFailedError);
      assert.deepEqual([error.code, error.retryable], ["PARENT_TASK_UNAVAILABLE", true]);
      return true;
    });
  });

  it("refuses a request that Duale AI refuses, and names the field", async () => {
    const task = await createMockSdk(() => "Done.").ask("Go.");
    await assert.rejects(task.stop(""), (error) => {
      assert.ok(error instanceof BusinessError);
      assert.equal(error.code, "VALIDATION_ERROR");
      assert.match(error.problemDetails?.errors[0]?.field ?? "", /reason$/);
      return true;
    });
  });

  it("stops a Task when the caller asks", async () => {
    const stopped = Promise.withResolvers<undefined>();
    const after = Promise.withResolvers<unknown>();
    const sdk = createMockSdk(async (task) => {
      await stopped.promise;
      try {
        task.write("Too late");
      } catch (error) {
        after.resolve(error);
        throw error;
      }
      after.resolve(undefined);
      return "Too late";
    });
    const task = await sdk.ask("Work.", { taskId: "order-1042", streaming: true });
    const accepted = await task.stop("Wrong supplier list");
    stopped.resolve(undefined);
    assert.equal(accepted.taskId, "order-1042");
    await assert.rejects(task.result(), (error) => {
      assert.ok(error instanceof TaskStoppedError);
      assert.deepEqual([error.cause, error.reason], ["stop_request", "Wrong supplier list"]);
      return true;
    });
    assert.ok((await after.promise) instanceof Error);
  });

  it("passes a Task on to a page", async () => {
    const task = await createMockSdk(() => "Hello!").ask("Greet.");
    const response = await task.toResponse();
    assert.equal(response.status, 200);
    const page = await response.text();
    assert.match(page, /^data: "Hello!"$/m);
    assert.match(page, /event: done\ndata: \{"status":"completed"\}\n\n$/);
  });

  it("keeps Libraries and their documents", async () => {
    const { libraries } = createMockSdk(() => "Done.");
    const { id, path, updatedBy } = await libraries.create({ path: "contracts/2026" });
    assert.equal(path, "contracts/2026");
    assert.match(updatedBy, /^service_account:/);
    assert.equal((await libraries.create({ path: "contracts/2026" })).id, id);
    assert.deepEqual((await libraries.update(id, { tags: { year: 2026 } })).tags, { year: 2026 });
    await libraries.create({ path: "contracts/2027" });
    // As Duale AI: the newest first.
    assert.deepEqual(
      (await libraries.list()).map((library) => library.path),
      ["contracts/2027", "contracts/2026"],
    );

    // Duale AI gives 100 documents at a time when the call does not say how many.
    const names = Array.from({ length: 101 }, (_, i) => `${i}.txt`);
    const files = names.map((filename) => ({ data: new Blob(["a"]), filename, description: `The file ${filename}` }));
    const receipts = await libraries.upload(id, files);
    const documents = await Promise.all(receipts.map(({ documentId }) => libraries.waitForDocument(id, documentId)));
    assert.deepEqual(
      documents.map(({ filename, description, status, sizeBytes }) => ({ filename, description, status, sizeBytes })),
      names.map((filename) => ({ filename, description: `The file ${filename}`, status: "ready", sizeBytes: 1 })),
    );
    const pageOne = await libraries.listDocuments(id);
    const pageTwo = await libraries.listDocuments(id, { limit: 500, cursor: pageOne.nextCursor });
    assert.deepEqual([pageOne.documents.length, pageTwo.documents.length, pageTwo.nextCursor], [100, 1, null]);
    const listed = [...pageOne.documents, ...pageTwo.documents].map(({ filename }) => filename);
    assert.deepEqual(listed.sort(), names.sort());

    const documentId = receipts[0]?.documentId ?? "";
    await libraries.deleteDocument(id, documentId);
    await libraries.deleteDocument(id, documentId);
    await assert.rejects(libraries.getDocument(id, documentId), { code: "NOT_FOUND" });
    assert.equal((await libraries.listDocuments(id)).nextCursor, null);
    // Only a person can.
    await assert.rejects(libraries.delete(id), DualeAIAuthError);
  });

  it("checks the files before it starts a Task", async () => {
    let started = false;
    const sdk = createMockSdk(() => {
      started = true;
      return "Done.";
    });
    await assert.rejects(
      sdk.ask("Read.", { files: [{ data: new Blob([]), filename: "empty.txt" }] }),
      (error) => error instanceof LibraryUploadError && error.filename === "empty.txt",
    );
    assert.equal(started, false);
  });

  it("needs no network and no setting, and leaves no timer behind", async () => {
    const { env } = process;
    const { fetch } = globalThis;
    const touched: string[] = [];
    process.env = new Proxy(env, {
      get(target, name) {
        if (String(name).startsWith("DUALEAI")) touched.push(String(name));
        return target[String(name)];
      },
    });
    globalThis.fetch = (() => touched.push("fetch")) as unknown as typeof fetch;
    const left = await timersLeft(async () => {
      const sdk = createMockSdk((task) => task.callTool("lookup_stock", { sku: "sku-1" }));
      declareStock(sdk, () => "8 left");
      const files = [{ data: new Blob(["Clause 1"]), filename: "2026.txt" }];
      assert.equal(await (await sdk.ask("Look.", { files })).result(), "8 left");
      const lost = createMockSdk((task) => task.disconnect());
      declareStock(lost, () => 8);
      await assert.rejects((await lost.ask("Look.")).result(), DualeAIConnectionError);
      await sdk.close();
      await lost.close();
    }).finally(() => {
      process.env = env;
      globalThis.fetch = fetch;
    });
    assert.deepEqual([touched, left], [[], 0]);
  });
});
