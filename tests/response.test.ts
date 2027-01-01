import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { inspect } from "node:util";
import { toStandardJsonSchema } from "@valibot/to-json-schema";
import * as dualeai from "dualeai";
import {
  BusinessError,
  createSdk,
  DualeAIConnectionError,
  ResultValidationError,
  TaskFailedError,
  TaskStoppedError,
} from "dualeai";
import type { DualeAISDK } from "dualeai";
import * as v from "valibot";
import { z } from "zod";
import { block, completed, LiveTask, timestamp, type TaskEvent } from "./support/live-task.ts";
import { startPlatform, TASKS } from "./support/platform.ts";
import type { Platform } from "./support/platform.ts";
import { problem, quickSdk, quiet } from "./support/shared.ts";

const TASK = "order-1042";

let platform: Platform;
let sdk: DualeAISDK;
beforeEach(async () => {
  platform = await startPlatform();
  platform.on("http-bridge", "POST", TASKS, () => ({ status: 202 }));
  const { token, endpoint, trustedRootsFile } = platform;
  sdk = createSdk({ token, endpoint, trustedRootsFile, logger: quiet });
});
afterEach(async () => {
  await sdk.close();
  await platform.stop();
});

const delta = (sequence: number, text: string, generation = 1): TaskEvent => ({
  type: "content.delta",
  delta: text,
  generation,
  sequence,
});
const reset = (generation: number): TaskEvent => ({ type: "content.reset", generation });

/** What Duale AI holds of the Task, to its end. */
function holds(...events: TaskEvent[]): void {
  platform.on("http-bridge", "GET", `${TASKS}/${TASK}`, () => ({ events: events.map(block) }));
}
/** The Task while it runs. Once its connection is lost, no other one opens. */
function running(): LiveTask {
  const live = new LiveTask();
  const answers = [live.answer];
  platform.on("http-bridge", "GET", `${TASKS}/${TASK}`, () => answers.shift() ?? { cut: true });
  return live;
}
async function all(steps: AsyncIterable<string>): Promise<string[]> {
  const seen: string[] = [];
  for await (const step of steps) seen.push(step);
  return seen;
}

// ---- result()

test("a text comes back as it was written, as many times as it is read", async () => {
  holds(delta(0, "Hel"), completed("Hello.", null));
  const task = await sdk.ask("Say hello.", { taskId: TASK });
  assert.equal(await task.result(), "Hello.");
  assert.equal(await task.result(), "Hello.");
  // Another process, or the same one after a restart.
  assert.equal(await sdk.openTask(TASK).result(), "Hello.");
});

test("the connection of a Task that ended serves the next requests", async () => {
  async function* events(): AsyncGenerator<string> {
    yield block(completed("Hello.", null), 0);
    // The end comes a moment behind, as on a line.
    await delay(20);
  }
  platform.on("http-bridge", "GET", `${TASKS}/${TASK}`, () => ({ events: events() }));
  const task = sdk.openTask(TASK);
  for (let read = 0; read < 5; read += 1) await task.result();
  const ports = platform.outer.map(({ port }) => port);
  // Two at most: the key and the credential leave at once.
  assert.ok(new Set(ports).size <= 2, ports.join());
});

test("a result does not wait for an answer that never ends", async () => {
  async function* events(): AsyncGenerator<string> {
    yield block(completed("Hello.", null), 0);
    await new Promise(() => undefined);
  }
  platform.on("http-bridge", "GET", `${TASKS}/${TASK}`, () => ({ events: events() }));
  const startedAt = performance.now();
  assert.equal(await sdk.openTask(TASK).result(), "Hello.");
  assert.ok(performance.now() - startedAt < 5_000);
});

test("a schema gives an object, a list or a single value", async () => {
  holds(completed(null, { supplier: "Acme", units: 3 }));
  const Order = z.object({ supplier: z.string(), units: z.number() });
  assert.deepEqual(await sdk.openTask(TASK, { result: Order }).result(), { supplier: "Acme", units: 3 });
  holds(completed(null, { value: ["Acme", "Globex"] }));
  assert.deepEqual(await sdk.openTask(TASK, { result: z.array(z.string()) }).result(), ["Acme", "Globex"]);
  holds(completed(null, { value: false }));
  assert.equal(await sdk.openTask(TASK, { result: z.boolean() }).result(), false);
});

test("a result that its schema refuses is kept on the error, and nothing prints it", async () => {
  // Valibot quotes the refused value in its message.
  const Order = toStandardJsonSchema(v.object({ lines: v.array(v.object({ sku: v.picklist(["sku-1"]) })) }));
  const result = { lines: [{ sku: "private-value" }] };
  holds(completed(null, result));
  await assert.rejects(sdk.openTask(TASK, { result: Order }).result(), (error) => {
    assert.ok(error instanceof ResultValidationError);
    assert.equal(error.taskId, TASK);
    assert.equal(error.retryable, false);
    assert.deepEqual(error.result, result);
    const places = error.issues.map(({ path }) => path);
    assert.deepEqual(places, [["lines", 0, "sku"]]);
    for (const printed of [error.message, inspect(error), JSON.stringify(error), String(error.stack)]) {
      assert.doesNotMatch(printed, /private-value/);
    }
    return true;
  });
});

const failed: TaskEvent = {
  type: "task.error",
  timestamp,
  data: {
    ...{ title: "LLM Configuration Unavailable", status: 503, detail: "No configured model can process this request." },
    ...{ error_code: "LLM_CONFIG_UNAVAILABLE", retryable: null, owner_action_required: true },
    trace_id: "0af7651916cd43dd8448eb211c80319c",
  },
};
function isTheFailure(error: unknown): boolean {
  assert.ok(error instanceof TaskFailedError);
  assert.equal(error.taskId, TASK);
  assert.equal(error.code, "LLM_CONFIG_UNAVAILABLE");
  assert.equal(error.retryable, false);
  assert.equal(error.problemDetails?.ownerActionRequired, true);
  assert.equal(error.traceId, "0af7651916cd43dd8448eb211c80319c");
  assert.match(error.message, /No configured model can process this request\./);
  return true;
}
test("a Task that failed or stopped throws what happened", async () => {
  holds(failed);
  await assert.rejects(sdk.openTask(TASK).result(), isTheFailure);

  holds({ type: "task.stopped", timestamp, cause: "stop_request", reason: "Wrong supplier list" });
  await assert.rejects(sdk.openTask(TASK).result(), (error) => {
    assert.ok(error instanceof TaskStoppedError);
    assert.equal(error.taskId, TASK);
    assert.equal(error.cause, "stop_request");
    assert.equal(error.reason, "Wrong supplier list");
    return true;
  });
});

test("each error carries the name that the package gives to its class", () => {
  const classes = Object.entries<unknown>(dualeai).filter(
    ([, one]) => typeof one === "function" && one.prototype instanceof Error,
  );
  assert.ok(classes.length > 0);
  for (const [name, one] of classes) assert.equal((one as typeof Error).prototype.name, name);
});

// ---- status()

const STATUS = `/v1/hpke/agents/stock-desk/tasks/${TASK}/status`;
/** What Duale AI answers at 09:33 about a Task that runs. A time can have microseconds, and any zone. */
const RUNNING = {
  status: "running",
  public_error_code: null,
  started_at: "2026-12-28T10:30:00.250001+01:00",
  ended_at: null,
  task_time_seconds: 179,
  observed_at: "2026-12-28T09:33:00Z",
};
const ENDED = { ended_at: "2026-12-28T09:32:00Z", task_time_seconds: 119 };
const REFUSED = { ...ENDED, started_at: null, task_time_seconds: null };
const startedAt = new Date(Date.UTC(2026, 11, 28, 9, 30, 0, 250));
const endedAt = new Date(Date.UTC(2026, 11, 28, 9, 32, 0));
const statusAnswers = (status: number, json: object): void => {
  platform.on("analytics", "GET", STATUS, () => ({ status, json }));
};

for (const { what, recorded, expected } of [
  { what: "running", recorded: {}, expected: { status: "running", errorCode: null, startedAt, endedAt: null } },
  {
    what: "completed",
    recorded: { ...ENDED, status: "completed" },
    expected: { status: "completed", errorCode: null, startedAt, endedAt },
  },
  {
    what: "stopped",
    recorded: { ...ENDED, status: "stopped" },
    expected: { status: "stopped", errorCode: null, startedAt, endedAt },
  },
  {
    what: "failed",
    recorded: { ...ENDED, status: "failed", public_error_code: "TASK_DEADLINE_EXCEEDED" },
    expected: { status: "failed", errorCode: "TASK_DEADLINE_EXCEEDED", startedAt, endedAt },
  },
  {
    what: "refused before its start",
    recorded: { ...REFUSED, status: "failed", public_error_code: "BILLING_LIMIT_EXCEEDED" },
    expected: { status: "failed", errorCode: "BILLING_LIMIT_EXCEEDED", startedAt: null, endedAt },
  },
  {
    what: "no end recorded",
    recorded: { status: "outcome_not_recorded", task_time_seconds: null },
    expected: { status: "outcome_not_recorded", errorCode: null, startedAt, endedAt: null },
  },
  {
    what: "a word, a code and a field of a later version",
    recorded: { status: "paused", public_error_code: "LATER_CODE", later: { a: [1] } },
    expected: { status: "paused", errorCode: "LATER_CODE", startedAt, endedAt: null },
  },
]) {
  test(`status() says at once what is recorded: ${what}`, async () => {
    statusAnswers(200, { ...RUNNING, ...recorded });
    assert.deepEqual(await sdk.openTask(TASK).status(), expected);
    assert.equal(platform.received.length, 1);
  });
}

test("the status of an unknown Task is null, after one question about this Task", async () => {
  statusAnswers(404, problem(404, "NOT_FOUND", "Nothing is recorded for this Task"));
  // Just sent, waiting to start, or a wrong ID: nothing tells one from the other.
  assert.equal(await sdk.openTask(TASK).status(), null);
  const asked = platform.received.map(({ path, body }) => ({ path, body }));
  assert.deepEqual(asked, [{ path: `${STATUS}?tenant_id=acme`, body: undefined }]);
});

for (const { what, status, expected } of [
  {
    what: "a service that is down",
    status: 503,
    expected: { name: "DualeAIConnectionError", code: "SERVICE_UNAVAILABLE", taskId: TASK, retryable: true },
  },
  {
    what: "a refusal",
    status: 422,
    expected: { name: "BusinessError", code: "VALIDATION_ERROR", taskId: TASK, retryable: false },
  },
]) {
  test(`any other answer about the status is an error, and never an unknown Task: ${what}`, async () => {
    await using quick = quickSdk(platform, { attempts: 2 });
    statusAnswers(status, problem(status, expected.code, "Not now."));
    await assert.rejects(quick.openTask(TASK).status(), expected);
  });
}

test("a wrong status is refused", async () => {
  statusAnswers(200, { ...RUNNING, started_at: undefined });
  const refused = { name: "DualeAIConnectionError", retryable: false, taskId: TASK };
  await assert.rejects(sdk.openTask(TASK).status(), { ...refused, message: /status\(\)\.started_at/ });
});

// ---- llmCost()

const COSTS = "/v1/hpke/metrics/tenant/acme/task-llm-costs";
/** How the request names this Task, and how the answer names it back. */
const ASKED = { agent_id: "stock-desk", task_id: TASK };
const costAnswers = (json: object): void => {
  platform.on("analytics", "POST", COSTS, () => ({ status: 200, json }));
};
/** What Duale AI says of one currency. */
const costIn = (currency: string, total_cost: number, category = "work") => ({
  currency,
  total_cost,
  categories: [{ category, total_cost, total_tokens: 1_200 }],
});
/** What Duale AI says of a Task that started. */
const found = (...cost_by_currency: object[]) => ({ result: "found", task: ASKED, cost_by_currency });
const NOT_FOUND = { result: "not_found", task: ASKED };

test("the cost is the amount of each currency", async () => {
  costAnswers({ tasks: [found(costIn("EUR", 0.000015), costIn("JPY", 93), costIn("USD", 1250.62))] });
  assert.deepEqual(await sdk.openTask(TASK).llmCost(), { byCurrency: { EUR: 0.000015, JPY: 93, USD: 1250.62 } });
});

test("an unknown cost is an empty object, and not an unknown Task", async () => {
  costAnswers({ tasks: [found()] });
  assert.deepEqual(await sdk.openTask(TASK).llmCost(), { byCurrency: {} });
});

test("the words and the fields of a later version do not hide the cost", async () => {
  const cost = { ...costIn("USD", 0.62, "a_later_category"), later: 1 };
  costAnswers({ tasks: [{ ...found(cost), later: { a: [1] } }] });
  assert.deepEqual(await sdk.openTask(TASK).llmCost(), { byCurrency: { USD: 0.62 } });
});

test("the cost of a Task that never started is null, after one question about this Task", async () => {
  costAnswers({ tasks: [NOT_FOUND] });
  assert.equal(await sdk.openTask(TASK).llmCost(), null);
  const asked = platform.received.map(({ path, body }) => ({ path, body }));
  assert.deepEqual(asked, [{ path: COSTS, body: { tasks: [ASKED] } }]);
});

test("a Task whose cost is refused throws an auth error that names the Agent", async () => {
  costAnswers({ tasks: [{ result: "forbidden", task: ASKED }] });
  await assert.rejects(sdk.openTask(TASK).llmCost(), {
    name: "DualeAIAuthError",
    message: /Check the Agent/u,
    code: "AUTHORIZATION_FAILED",
    retryable: false,
    taskId: TASK,
  });
});

test("an installation that gives no cost is an error, and never an unknown Task", async () => {
  platform.on("analytics", "POST", COSTS, () => ({ status: 404, json: problem(404, "NOT_FOUND", "Not Found") }));
  await assert.rejects(sdk.openTask(TASK).llmCost(), { name: "BusinessError", code: "NOT_FOUND", taskId: TASK });
});

for (const { what, answer } of [
  { what: "no Task", answer: { tasks: [] } },
  { what: "this Task twice", answer: { tasks: [NOT_FOUND, NOT_FOUND] } },
  { what: "another Task", answer: { tasks: [{ ...NOT_FOUND, task: { ...ASKED, task_id: "order-1043" } }] } },
  {
    what: "the Executors of a Task",
    answer: { executors: [], combined: { cost_by_currency: [], input_tokens: 0, output_tokens: 0, models: [] } },
  },
  { what: "a result of a later version", answer: { tasks: [{ result: "a_later_result", task: ASKED }] } },
  { what: "a wrong amount", answer: { tasks: [found(costIn("USD", -0.62))] } },
]) {
  test(`an answer about the cost that does not give this one Task is refused: ${what}`, async () => {
    costAnswers(answer);
    const refused = { name: "DualeAIConnectionError", retryable: false, taskId: TASK, message: /llmCost\(\)/ };
    await assert.rejects(sdk.openTask(TASK).llmCost(), refused);
  });
}

// ---- streamText()

test("each step is the whole text so far, whatever the order of its pieces", async () => {
  const live = running();
  const steps = sdk.openTask(TASK).streamText();
  const now = async (): Promise<unknown> => (await steps.next()).value;

  live.send(delta(0, "Hel"));
  assert.equal(await now(), "Hel");
  // The numbers of the pieces can have holes, and a piece can come after a later one.
  live.send(delta(4, "world"));
  assert.equal(await now(), "Helworld");
  live.send(delta(2, "lo "));
  assert.equal(await now(), "Hello world");
  live.send(delta(9, "!"));
  assert.equal(await now(), "Hello world!");

  // The model starts again: nothing of the first attempt may stay, nor come back.
  live.send(reset(2));
  assert.equal(await now(), "");
  live.send(delta(10, "?", 1));
  live.send(delta(0, "Good", 2));
  assert.equal(await now(), "Good");
  // An event of a later version of Duale AI.
  live.send({ type: "task.weather", timestamp });
  live.send(delta(11, "?", 1));
  live.send(delta(1, " day", 2));
  assert.equal(await now(), "Good day");
  // The start of a third attempt can be lost: its first piece says enough.
  live.send(delta(1, "Bye", 3));
  assert.equal(await now(), "Bye");

  live.send(completed("Bye.", null));
  assert.equal(await now(), "Bye.");
  assert.equal((await steps.next()).done, true);
});

test("the last step is the final text, once, even when nothing came before it", async () => {
  holds(completed("Hello.", null));
  assert.deepEqual(await all(sdk.openTask(TASK).streamText()), ["Hello."]);

  const live = running();
  const steps = sdk.openTask(TASK).streamText();
  live.send(delta(0, "Hello."));
  assert.deepEqual(await steps.next(), { done: false, value: "Hello." });
  live.send(completed("Hello.", null));
  assert.deepEqual(await steps.next(), { done: true, value: undefined });
});

test("a long text that is there already does not come back piece by piece", async () => {
  const pieces = Array.from({ length: 5_000 }, (_, index) => `${index} `);
  holds(...pieces.map((piece, index) => delta(index, piece)), completed(pieces.join(""), null));
  const steps = await all(sdk.openTask(TASK).streamText());
  assert.equal(steps.at(-1), pieces.join(""));
  assert.ok(steps.length < pieces.length / 10, `${steps.length} steps`);
  // Each step only adds to the one before.
  assert.ok(steps.every((step, index) => index === 0 || step.startsWith(steps[index - 1] ?? "")));
});

test("the loop throws as result() does when the Task fails after some text", async () => {
  const live = running();
  const steps = sdk.openTask(TASK).streamText();
  live.send(delta(0, "Hel"));
  assert.equal((await steps.next()).value, "Hel");
  live.send(failed);
  await assert.rejects(steps.next(), isTheFailure);
});

test("a lost connection throws after some text, and never looks like the end", async () => {
  const quick = quickSdk(platform, { attempts: 2 });
  const live = running().write("Hel");
  const steps = quick.openTask(TASK).streamText();
  assert.equal((await steps.next()).value, "Hel");
  live.lose();
  await assert.rejects(steps.next(), (error) => {
    assert.ok(error instanceof DualeAIConnectionError);
    assert.equal(error.taskId, TASK);
    assert.equal(error.retryable, true);
    return true;
  });
  await quick.close();
});

test("whoever leaves the loop leaves the Task, which goes on", async () => {
  const live = running();
  live.send(delta(0, "Hel"));
  for await (const step of sdk.openTask(TASK).streamText()) {
    assert.equal(step, "Hel");
    break;
  }
  await live.left;
  // This call leaves after everything that the SDK sent before.
  await assert.rejects(sdk.libraries.list(), BusinessError);
  const paths = platform.received.map(({ method, path }) => `${method} ${path}`);
  assert.deepEqual(paths.slice(0, -1), [`GET ${TASKS}/${TASK}`]);
});

test("a signal ends result(), status(), llmCost(), streamText() and stop() for its own reason", async () => {
  const reason = new Error("the visitor left");
  const live = running();
  const leaving = new AbortController();
  const steps = sdk.openTask(TASK).streamText({ signal: leaving.signal });
  live.send(delta(0, "Hel"));
  await steps.next();
  const [next, result] = [steps.next(), sdk.openTask(TASK).result({ signal: leaving.signal })];
  leaving.abort(reason);
  await assert.rejects(next, (error) => error === reason);
  await assert.rejects(result, (error) => error === reason);
  await assert.rejects(sdk.openTask(TASK).status({ signal: leaving.signal }), (error) => error === reason);
  await assert.rejects(sdk.openTask(TASK).llmCost({ signal: leaving.signal }), (error) => error === reason);
  await assert.rejects(sdk.openTask(TASK).stop("Late", { signal: leaving.signal }), (error) => error === reason);
  await live.left;
});

test("a Task that gives data has no text to stream", async () => {
  const task = sdk.openTask(TASK, { result: z.object({ units: z.number() }) });
  await assert.rejects(task.streamText().next(), { name: "TypeError", message: /result\(\)/ });
  assert.deepEqual(platform.outer, []);
});

// ---- stop(), and the handle itself

test("stop() sends the reason, and says when Duale AI took it", async () => {
  platform.on("http-bridge", "POST", `${TASKS}/${TASK}/stop`, () => ({
    status: 202,
    json: { task_id: TASK, accepted_at: "2026-12-27T09:31:02.5Z" },
  }));
  assert.deepEqual(await sdk.openTask(TASK).stop("Wrong supplier list"), {
    taskId: TASK,
    acceptedAt: new Date(Date.UTC(2026, 11, 27, 9, 31, 2, 500)),
  });
  assert.deepEqual(platform.received[0]?.body, { reason: "Wrong supplier list" });
  platform.on("http-bridge", "POST", `${TASKS}/${TASK}/stop`, () => ({ cut: true }));
  const quick = quickSdk(platform, { attempts: 1 });
  await assert.rejects(quick.openTask(TASK).stop("Late"), { name: "DualeAIConnectionError", taskId: TASK });
});

test("a handle prints as its ID, and is not a promise", async () => {
  const task = await sdk.ask("Say hello.", { taskId: TASK });
  assert.equal(JSON.stringify({ task }), `{"task":{"taskId":"${TASK}"}}`);
  // `await` on a value that has a `then` would wait for something else than the handle.
  assert.equal("then" in task, false);
});
