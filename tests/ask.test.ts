import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { setImmediate as turn, setTimeout as delay } from "node:timers/promises";
import {
  BusinessError,
  ConfigurationError,
  createSdk,
  DualeAIAuthError,
  DualeAIConnectionError,
  DualeAIError,
} from "dualeai";
import type { AgentResponse, DualeAISDK } from "dualeai";
import { type } from "arktype";
import { z } from "zod";
import { ACCESS_TOKEN, startPlatform, TASKS } from "./support/platform.ts";
import type { Answer, Platform } from "./support/platform.ts";
import { block, completed, timestamp } from "./support/live-task.ts";
import { problem, quickSdk, quiet } from "./support/shared.ts";

const REGISTRATION = "/v1/hpke/agent/registration";
const LIBRARIES = "/v1/hpke/tenants/acme";
const MINUTE = 60_000;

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

/** The requests that hand a Task over, as Duale AI reads them. */
function handedOver(): Record<string, unknown>[] {
  return platform.received
    .filter(({ method, path }) => method === "POST" && path === TASKS)
    .map(({ body }) => body as Record<string, unknown>);
}
/** Everything that the SDK sent before now: this last call left after it. */
async function sent(): Promise<string[]> {
  await assert.rejects(sdk.libraries.list(), BusinessError);
  return platform.received.map(({ method, path }) => `${method} ${path}`).slice(0, -1);
}
/** Whether nothing has settled it yet. */
async function waits(promise: Promise<unknown>): Promise<boolean> {
  const settled = promise.then(
    () => false,
    () => false,
  );
  return Promise.race([settled, turn(true)]);
}
/** Declares a Tool, which the SDK offers before the next Task leaves. */
function declareTool(sdk: DualeAISDK, run: () => number = () => 3): void {
  sdk.tool(
    {
      name: "read_stock",
      description: "Units in stock.",
      inputSchema: z.object({ sku: z.string() }),
      timeoutMs: 1_000,
    },
    run,
  );
}

test("every option reaches Duale AI, in its own words", async () => {
  const task = await sdk.ask("Compare the offers.", {
    taskId: "supplier-order-1042",
    deadline: new Date("2030-01-02T03:04:05.678Z"),
    priority: "fast",
    routing: {
      targetAccuracy: 0.85,
      targetPermissiveness: 0.1,
      costSensitivity: 0.2,
      speedPreference: 0.5,
      requiredCapabilities: ["math"],
      preferredCapabilities: ["finance"],
    },
    result: "markdown",
    streaming: true,
  });
  assert.equal(task.taskId, "supplier-order-1042");
  assert.deepEqual(handedOver(), [
    {
      type: "create",
      task_id: "supplier-order-1042",
      objective: "Compare the offers.",
      deadline: "2030-01-02T03:04:05.678Z",
      priority: "fast",
      routing_policy: {
        target_accuracy: 0.85,
        target_permissiveness: 0.1,
        cost_sensitivity: 0.2,
        speed_preference: 0.5,
        required_capabilities: ["math"],
        preferred_capabilities: ["finance"],
      },
      response_format: "markdown",
      response_stream: true,
    },
  ]);
  assert.equal(platform.received[0]?.identity, "service_account:stock-desk");
});

test("a request without options leaves every choice to Duale AI, and each Task has its own ID", async () => {
  const tasks = await Promise.all([
    sdk.ask("One."),
    sdk.ask("Two.", { taskId: undefined, ...{ temperature: undefined } }),
  ]);
  for (const { taskId } of tasks) {
    // What Duale AI accepts as the ID of a Task.
    assert.match(taskId, /^[A-Za-z0-9_-]{10,128}$/);
    const body = handedOver().find(({ task_id }) => task_id === taskId);
    assert.deepEqual(Object.keys(body ?? {}).sort(), ["deadline", "objective", "routing_policy", "task_id", "type"]);
    assert.deepEqual(body?.["routing_policy"], {});
  }
  assert.notEqual(tasks[0].taskId, tasks[1].taskId);
});

test("without a deadline, a Task has 30 minutes from when it leaves, however long came before", async () => {
  let ready = Infinity;
  platform.on("http-bridge", "POST", REGISTRATION, async () => {
    await delay(100);
    ready = Date.now();
    return { status: 202 };
  });
  declareTool(sdk);
  await sdk.ask("How many units?");
  const deadline = Date.parse(String(handedOver()[0]?.["deadline"]));
  assert.ok(deadline >= ready + 30 * MINUTE, `${ready + 30 * MINUTE - deadline} ms too short`);
  assert.ok(deadline <= Date.now() + 30 * MINUTE);
});

test("the files come first, then the Tools, then the Task, which names the files", async () => {
  const LIBRARY = "01935b8a-7fb0-7b6b-93f7-0123456789ab";
  const DOCUMENT = "376dbee0-d70a-52e4-a801-d9dd72a5a083";
  const at = "2026-12-27T09:30:00Z";
  const data = new TextEncoder().encode("12 units");
  // The Library of this Task holds the file already, as after a first try: `ask()` still waits until it is read.
  platform.on("libraries", "POST", "/v1/hpke/tenants/acme", ({ body }) => ({
    status: 200,
    json: {
      ...(body as object),
      id: LIBRARY,
      tags: {},
      updated_by: "x",
      updated_at: at,
      created_at: at,
      deleted_at: null,
    },
  }));
  let status = "processing";
  platform.on("libraries", "GET", `/v1/hpke/tenants/acme/${LIBRARY}/documents`, () => {
    const document = {
      ...{ document_id: DOCUMENT, library_id: LIBRARY, filename: "stock.txt", description: null, status },
      ...{ content_type: "text/plain", size_bytes: 8, page_count: 1, created_at: at, deleted_at: null },
      ...{ progress_pct: null, failure: null, tags: { sha256: createHash("sha256").update(data).digest("hex") } },
    };
    status = "ready";
    return { status: 200, json: { documents: [document], next_cursor: null } };
  });
  platform.on("http-bridge", "POST", REGISTRATION, () => ({ status: 202 }));
  declareTool(sdk);

  await sdk.ask("How many units?", { files: [{ data, filename: "stock.txt", description: "Counted today" }] });
  const steps = platform.received.map(({ service, path }) => (service === "libraries" ? "files" : path));
  assert.ok(steps.lastIndexOf("files") < steps.indexOf(REGISTRATION));
  assert.ok(steps.indexOf(REGISTRATION) < steps.indexOf(TASKS));
  assert.deepEqual(handedOver()[0]?.["attachments"], [
    { key: DOCUMENT, filename: "stock.txt", description: "Counted today" },
  ]);
});

test("ask() resolves once Duale AI has accepted the Task, and not before", async () => {
  const arrived = Promise.withResolvers<undefined>();
  const accepts = Promise.withResolvers<undefined>();
  platform.on("http-bridge", "POST", TASKS, async () => {
    arrived.resolve(undefined);
    await accepts.promise;
    return { status: 202 };
  });
  const asked = sdk.ask("Say hello.");
  await arrived.promise;
  assert.equal(await waits(asked), true);
  accepts.resolve(undefined);
  await asked;
});

test("a request whose answer was lost is sent again as it was, and stays one Task", async () => {
  const quick = quickSdk(platform, {});
  let tries = 0;
  platform.on("http-bridge", "POST", TASKS, () => {
    tries += 1;
    return tries === 1 ? { cut: true } : { status: 202 };
  });
  const task = await quick.ask("Say hello.");
  const [first, second, ...others] = handedOver();
  assert.equal(first?.["task_id"], task.taskId);
  assert.deepEqual(second, first);
  assert.deepEqual(others, []);
  await quick.close();
});

test("a refusal says why, for which Task, and is not tried again", async () => {
  const field = "body.create.objective";
  platform.on("http-bridge", "POST", TASKS, () => ({
    status: 422,
    json: {
      ...problem(422, "VALIDATION_ERROR", "The request is not valid."),
      errors: [{ message: "Bad", details: `Field '${field}' validation failed: Bad`, field }],
      trace_id: "0af7651916cd43dd8448eb211c80319c",
    },
  }));
  await assert.rejects(sdk.ask("Say hello.", { taskId: "order-1042" }), (error) => {
    assert.ok(error instanceof BusinessError);
    assert.equal(error.taskId, "order-1042");
    assert.equal(error.code, "VALIDATION_ERROR");
    assert.equal(error.traceId, "0af7651916cd43dd8448eb211c80319c");
    assert.match(error.message, /body\.create\.objective: Bad/);
    return true;
  });
  assert.equal(handedOver().length, 1);

  platform.on("http-bridge", "POST", TASKS, () => ({
    status: 403,
    json: problem(403, "AUTHORIZATION_FAILED", "The request is not valid."),
  }));
  await assert.rejects(sdk.ask("Say hello."), DualeAIAuthError);
});

test("two SDKs with one token each work for their own Agent", async () => {
  platform.on("http-bridge", "POST", REGISTRATION, () => ({ status: 202 }));
  platform.on("http-bridge", "POST", /\/tasks$/, () => ({ status: 202 }));
  const work = async (agentId: string): Promise<void> => {
    const { token, endpoint, trustedRootsFile } = platform;
    await using own = createSdk({ token, agentId, endpoint, trustedRootsFile, logger: quiet });
    declareTool(own);
    await own.ask("Read it.", { taskId: `task-of-${agentId}` });
    const files = [{ data: new Blob(["12 units"]), filename: "stock.txt" }];
    // This platform has no Library: only where the files were going counts.
    await assert.rejects(own.ask("Read it.", { taskId: `files-of-${agentId}`, files }), BusinessError);
  };
  await Promise.all([work("invoice-review"), work("contract-review")]);

  const bodies = platform.received.map(({ path, body }) => [path, body as Record<string, string>] as const);
  const tasks = bodies.filter(([path]) => path.endsWith("/tasks")).map(([path, body]) => [path, body["task_id"]]);
  assert.deepEqual(tasks.sort(), [
    ["/v1/hpke/tenants/acme/agents/contract-review/tasks", "task-of-contract-review"],
    ["/v1/hpke/tenants/acme/agents/invoice-review/tasks", "task-of-invoice-review"],
  ]);
  const offers = bodies.filter(([path]) => path === REGISTRATION).map(([, body]) => body["agent_id"]);
  assert.deepEqual(offers.sort(), ["contract-review", "invoice-review"]);
  const folders = bodies.filter(([path]) => path === LIBRARIES).map(([, body]) => body["path"]);
  assert.deepEqual(folders.sort(), [
    "agent/contract-review/task/files-of-contract-review",
    "agent/invoice-review/task/files-of-invoice-review",
  ]);
  assert.deepEqual([...new Set(platform.received.map(({ identity }) => identity))], ["service_account:stock-desk"]);
  assert.equal(platform.outer.filter(({ url }) => url.endsWith("/platform-token")).length, 1);
});

const FORBIDDEN: Answer = {
  status: 403,
  json: problem(403, "AUTHORIZATION_FAILED", "The caller lacks permission for this request."),
};
const ORDER = { taskId: "order-1042" };
for (const { what, at, work } of [
  {
    what: "the folder of its files",
    at: { service: "libraries", method: "POST", path: LIBRARIES },
    work: (sdk: DualeAISDK) =>
      sdk.ask("Read it.", { ...ORDER, files: [{ data: new Blob(["12 units"]), filename: "stock.txt" }] }),
  },
  {
    what: "its Tools",
    at: { service: "http-bridge", method: "POST", path: REGISTRATION },
    work: (sdk: DualeAISDK) => {
      declareTool(sdk);
      return sdk.ask("Read it.", ORDER);
    },
  },
  {
    what: "the Task",
    at: { service: "http-bridge", method: "POST", path: TASKS },
    work: (sdk: DualeAISDK) => sdk.ask("Read it.", ORDER),
  },
  {
    what: "its events",
    at: { service: "http-bridge", method: "GET", path: `${TASKS}/order-1042` },
    work: (sdk: DualeAISDK) => sdk.openTask("order-1042").result(),
  },
  {
    what: "its status",
    at: { service: "analytics", method: "GET", path: "/v1/hpke/agents/stock-desk/tasks/order-1042/status" },
    work: (sdk: DualeAISDK) => sdk.openTask("order-1042").status(),
  },
  {
    what: "its stop",
    at: { service: "http-bridge", method: "POST", path: `${TASKS}/order-1042/stop` },
    work: (sdk: DualeAISDK) => sdk.openTask("order-1042").stop("Wrong list"),
  },
] as const) {
  test(`when the Agent is refused, the error names the setting: ${what}`, async () => {
    platform.on(at.service, at.method, at.path, () => FORBIDDEN);
    await assert.rejects(work(sdk), (error) => {
      assert.ok(error instanceof DualeAIAuthError, String(error));
      const { message, code, retryable, taskId } = error;
      for (const words of ["The caller lacks permission", "DUALEAI_AGENT_ID", "createSdk({ agentId })"])
        assert.ok(message.includes(words), message);
      assert.deepEqual([code, retryable, taskId], ["AUTHORIZATION_FAILED", false, "order-1042"]);
      return true;
    });
  });
}

test("a refusal that the Agent does not cause names no setting", async () => {
  platform.on("libraries", "GET", LIBRARIES, () => FORBIDDEN);
  const saysNothingOfTheAgent = (type: typeof DualeAIError, code: string) => (error: unknown) => {
    assert.ok(error instanceof type, String(error));
    assert.equal(error.code, code);
    assert.doesNotMatch(error.message, /agent/i);
    return true;
  };
  await assert.rejects(sdk.libraries.list(), saysNothingOfTheAgent(DualeAIAuthError, "AUTHORIZATION_FAILED"));

  const ended = problem(401, "AUTHENTICATION_FAILED", "The presented platform token is invalid or expired");
  platform.on("http-bridge", "POST", TASKS, () => ({ status: 401, json: ended }));
  await assert.rejects(sdk.ask("Read it."), saysNothingOfTheAgent(DualeAIAuthError, "AUTHENTICATION_FAILED"));

  const invalid = problem(422, "VALIDATION_ERROR", "The request is not valid.");
  platform.on("http-bridge", "POST", TASKS, () => ({ status: 422, json: invalid }));
  await assert.rejects(sdk.ask("Read it."), saysNothingOfTheAgent(BusinessError, "VALIDATION_ERROR"));
});

test("when the Tools cannot be offered, each call throws for its own Task, and works when it is sent again", async () => {
  const quick = quickSdk(platform, { attempts: 1 });
  declareTool(quick);
  const refused = async (type: typeof DualeAIError, asked: Promise<unknown>): Promise<string> => {
    const error: unknown = await asked.catch((reason: unknown) => reason);
    assert.ok(error instanceof type, String(error));
    assert.ok(error.taskId !== null, error.message);
    return error.taskId;
  };
  const body = JSON.stringify(problem(401, "AUTHENTICATION_FAILED", "Service token is not valid"));
  platform.intercept(({ url }) => (url.endsWith("/platform-token") ? { status: 401, body } : undefined));
  assert.equal(await refused(DualeAIAuthError, quick.ask("One.", { taskId: "order-1042" })), "order-1042");
  platform.intercept(() => undefined);

  platform.on("http-bridge", "POST", REGISTRATION, () => ({
    status: 503,
    json: problem(503, "SERVICE_UNAVAILABLE", "Try again."),
  }));
  // Both wait for the same offer.
  const [first, second] = await Promise.all([
    refused(DualeAIConnectionError, quick.ask("One.", { taskId: "order-1042" })),
    refused(DualeAIConnectionError, quick.ask("Two.")),
  ]);
  assert.equal(first, "order-1042");
  assert.notEqual(second, first);

  // The reason of a signal stays what it is, even when it is one of our errors.
  const reason = new DualeAIError("Another Task failed.", {});
  await assert.rejects(quick.ask("One.", { signal: AbortSignal.abort(reason) }), (error) => error === reason);

  platform.on("http-bridge", "POST", REGISTRATION, () => ({ status: 202 }));
  await quick.ask("Two.", { taskId: second });
  assert.deepEqual(
    handedOver().map(({ task_id }) => task_id),
    [second],
  );
  await quick.close();
});

/** What JavaScript lets a customer write. */
type Untyped = Record<"ask" | "next", (objective: unknown, options?: unknown) => Promise<unknown>>;

test("what cannot be right is refused before any request, with what to write", async () => {
  const { ask } = sdk as unknown as Untyped;
  const wrong: [refused: () => Promise<unknown>, says: RegExp][] = [
    [() => ask("x", new AbortController().signal), /ask\(\) takes its options in an object/],
    [() => ask("x", null), /ask\(\) takes its options in an object/],
    [() => ask("x", ["order-1042"]), /ask\(\) takes its options in an object/],
    [() => ask("x", { prioritty: "fast" }), /ask\(\).*"prioritty".* priority,/],
    [() => ask("x", { routing: { target_accuracy: 1 } }), /"target_accuracy".* targetAccuracy,/],
    [() => ask("x", { deadline: 600_000 }), /"deadline" takes a valid Date/],
    [() => ask("x", { deadline: new Date("tomorrow") }), /"deadline" takes a valid Date/],
    [() => ask("x", { files: "2025.pdf" }), /"files" takes a list/],
    [() => ask("x", { result: "md" }), /"result".*markdown/],
    [() => ask("x", { result: z.object({ day: z.date() }) }), /[Dd]ate/],
    [() => ask("x", { result: type({ day: "Date" }) }), /[Dd]ate/],
  ];
  for (const [refused, says] of wrong) {
    await assert.rejects(refused, (error) => {
      assert.ok(error instanceof TypeError);
      assert.match(error.message, says);
      return true;
    });
  }
  assert.deepEqual(platform.outer, []);
});

const files = [{ data: new Blob(["12 units"]), filename: "stock.txt" }];

test("a value that Duale AI refuses is refused before the files leave, with what it takes and never quoted", async () => {
  const { ask } = sdk as unknown as Untyped;
  const { next } = sdk.openTask("order-1042") as unknown as Untyped;
  const wrong: [objective: unknown, options: object, says: RegExp][] = [
    [{ private: "x" }, {}, /"objective".*string/],
    ["", {}, /"objective"/],
    ["private ".repeat(12_501), {}, /"objective".*100000 characters/],
    ["x", { priority: "private" }, /"priority".* fast/],
    ["x", { routing: { targetAccuracy: 85 } }, /"routing\.targetAccuracy"/],
    ["x", { routing: { requiredCapabilities: ["private"] } }, /"routing\.requiredCapabilities\.0".* math,/],
    ["x", { routing: { preferredCapabilities: null } }, /"routing\.preferredCapabilities"/],
    ["x", { result: { type: "number", multipleOf: 85e18 } }, /"result".* whole number .*9007199254740991/],
    ["x", { streaming: "private" }, /"streaming".*boolean/],
  ];
  for (const [objective, options, says] of wrong) {
    for (const call of [ask, next]) {
      await assert.rejects(call(objective, { files, ...options }), (error) => {
        assert.ok(error instanceof TypeError, String(error));
        assert.match(error.message, says);
        assert.doesNotMatch(error.message, /private|85/);
        return true;
      });
    }
  }
  assert.deepEqual(platform.outer, []);
});

test("next() refuses the ID of the Task that it continues, before the files leave", async () => {
  const task = sdk.openTask("order-1042");
  await assert.rejects(task.next("Again.", { taskId: "order-1042", files }), (error) => {
    assert.ok(error instanceof TypeError, String(error));
    assert.match(error.message, /"taskId" of its own/);
    return true;
  });
  assert.deepEqual(platform.outer, []);
});

test("a wrong Task ID is one error, whatever is wrong with it and wherever it is given", async () => {
  const { ask } = sdk as unknown as Untyped;
  const { next } = sdk.openTask("order-1042") as unknown as Untyped;
  for (const taskId of ["..", "../../agent", "order 1042", "short", "x".repeat(129), "", null]) {
    const calls: Record<string, () => unknown> = {
      "ask()": () => ask("x", { taskId, files }),
      "next()": () => next("x", { taskId, files }),
      "openTask()": () => sdk.openTask(taskId as string),
    };
    for (const [name, call] of Object.entries(calls)) {
      await assert.rejects(
        async () => {
          await call();
        },
        {
          name: "TypeError",
          message: `${name} takes a "taskId" of 10 to 128 letters, digits, "_" or "-".`,
        },
      );
    }
  }
  assert.deepEqual(platform.outer, []);
});

test("to create the SDK and to open a Task start nothing: no request, no timer, no random value", async (t: TestContext) => {
  const timers = [t.mock.method(globalThis, "setTimeout"), t.mock.method(globalThis, "setInterval")];
  const others = [
    t.mock.method(globalThis, "fetch"),
    t.mock.method(crypto, "randomUUID"),
    t.mock.method(crypto, "getRandomValues"),
    t.mock.method(crypto.subtle, "generateKey"),
  ];
  // Two SDKs with one token share a credential, so this one has another token than `sdk`.
  const token = platform.tokenOf("night-desk");
  createSdk({ token, endpoint: platform.endpoint, logger: quiet }).openTask("order-1042");
  // Read at once: a connection of an earlier test can set a timer later.
  assert.ok(timers.every(({ mock }) => mock.callCount() === 0));
  await turn();
  assert.ok(others.every(({ mock }) => mock.callCount() === 0));
});

test("next() continues the Task, with the same form of result unless it gives another", async () => {
  const Decision = z.object({ supplier: z.string() });
  const first = await sdk.ask("Which supplier?", { taskId: "order-1042", result: Decision });
  const second = await first.next("And for a smaller order?", { taskId: "order-1042-small" });
  const third = await second.next("Explain it.", { result: "markdown", streaming: true });
  await sdk.openTask("order-1042").next("Say it again.");

  const [asked, same, words, opened] = handedOver();
  assert.equal(same?.["type"], "continue");
  assert.equal(same["parent_task_id"], "order-1042");
  assert.equal(same["task_id"], "order-1042-small");
  assert.equal(same["objective"], "And for a smaller order?");
  assert.equal(typeof asked?.["response_format"], "object");
  assert.deepEqual(same["response_format"], asked?.["response_format"]);
  assert.equal(words?.["parent_task_id"], "order-1042-small");
  assert.equal(words["task_id"], third.taskId);
  assert.equal(words["response_format"], "markdown");
  // What is not given is not sent: Duale AI then keeps the form, the streaming and the routing of the first Task.
  const kept = ["deadline", "objective", "parent_task_id", "routing_policy", "task_id", "type"];
  assert.deepEqual(Object.keys(opened ?? {}).sort(), kept);

  // The new Task is read with the schema that it inherits: as text, this result would be a string.
  const result = { completion: null, validated_data: { supplier: "Acme" } };
  const event = { type: "task.completed", timestamp: "2026-12-27T09:30:00Z", result };
  platform.on("http-bridge", "GET", `${TASKS}/order-1042-small`, () => ({
    events: [`id: 1\nevent: task.completed\ndata: ${JSON.stringify(event)}\n\n`],
  }));
  assert.deepEqual(await second.result(), { supplier: "Acme" });
});

test("the next Task offers the Tools again before Duale AI forgets them, 240 seconds after the last offer", async (t: TestContext) => {
  platform.on("http-bridge", "POST", REGISTRATION, () => ({ status: 202 }));
  declareTool(sdk);
  await sdk.ask("How many units?");
  const later = Date.now() + 239_000;
  t.mock.method(Date, "now", () => later);
  await sdk.ask("And now?");
  assert.equal(platform.received.filter(({ path }) => path === REGISTRATION).length, 2);
});

test("a Task that openTask() opens calls no Tool: the SDK that handed it over does", async () => {
  let calls = 0;
  declareTool(sdk, () => (calls += 1));
  const use = { type: "tool.use", timestamp, tool_call_id: "call-a", name: "read_stock", input: { sku: "sku-1" } };
  const deadline_at = new Date(Date.now() + MINUTE).toISOString();
  platform.on("http-bridge", "GET", `${TASKS}/order-1042`, () => ({
    events: [block({ ...use, deadline_at }, 0), block(completed("ok", null), 1)],
  }));
  assert.equal(await sdk.openTask("order-1042").result(), "ok");
  await sdk.close(); // it waits for the calls that run
  assert.equal(calls, 0);
  assert.deepEqual(
    platform.received.map(({ method, path }) => `${method} ${path}`),
    [`GET ${TASKS}/order-1042`],
  );
});

test("a signal ends the call for its own reason, and stops no Task", async () => {
  const reason = new Error("the visitor left");
  const arrived = Promise.withResolvers<undefined>();
  platform.on("http-bridge", "POST", TASKS, () => {
    arrived.resolve(undefined);
    return new Promise(() => undefined);
  });
  const leaving = new AbortController();
  const asked = sdk.ask("Say hello.", { signal: leaving.signal });
  await arrived.promise;
  leaving.abort(reason);
  await assert.rejects(asked, (error) => error === reason);

  await assert.rejects(sdk.ask("Say hello.", { signal: AbortSignal.abort(reason) }), (error) => error === reason);
  assert.deepEqual(await sent(), [`POST ${TASKS}`]);
});

test("close() ends what still waits and every later call, and stops no Task", async () => {
  const opened = Promise.withResolvers<undefined>();
  platform.on("http-bridge", "GET", `${TASKS}/order-1042`, () => {
    opened.resolve(undefined);
    return { events: silent() };
  });
  let task: AgentResponse;
  let waiting: Promise<string>;
  {
    const { token, endpoint, trustedRootsFile } = platform;
    await using own = createSdk({ token, endpoint, trustedRootsFile, logger: quiet });
    task = await own.ask("Say hello.", { taskId: "order-1042" });
    waiting = task.result();
    waiting.catch(() => undefined);
    await opened.promise;
    assert.equal(await waits(waiting), true);
  }
  const later = [() => task.result(), () => task.next("More."), () => task.stop("Late")];
  for (const call of [() => waiting, ...later]) {
    await assert.rejects(call, (error) => {
      assert.ok(error instanceof DualeAIConnectionError);
      assert.match(error.message, /closed/);
      assert.equal(error.retryable, false);
      return true;
    });
  }
  assert.deepEqual(
    platform.received.map(({ method, path }) => `${method} ${path}`),
    [`POST ${TASKS}`, `GET ${TASKS}/order-1042`],
  );
});
/** A Task that says nothing for as long as somebody reads it. */
async function* silent(): AsyncGenerator<string, void, undefined> {
  yield ": \n\n";
  await new Promise(() => undefined);
}

test("a person delegates a Task to the Agent that the page names, and offers no Tool", async () => {
  await using page = createSdk({
    signIn: {
      getCredential: () =>
        Promise.resolve({
          accessToken: ACCESS_TOKEN,
          createProof: (url, method, nonce) => Promise.resolve([method, url, nonce].join(" ")),
        }),
    },
    tenantId: "acme",
    agentId: "stock-desk",
    endpoint: platform.endpoint,
    trustedRootsFile: platform.trustedRootsFile,
    logger: quiet,
  });
  platform.on("http-bridge", "POST", /\/tasks$/, () => ({ status: 202 }));
  const { taskId } = await page.ask("How many units?");
  const [request] = platform.received;
  assert.equal(request?.path, TASKS);
  assert.match(request.identity, /^user:/);
  assert.equal((request.body as { task_id: string }).task_id, taskId);

  assert.throws(
    () =>
      page.tool(
        { name: "read_stock", description: "Units.", inputSchema: z.object({ sku: z.string() }), timeoutMs: 1_000 },
        () => 3,
      ),
    ConfigurationError,
  );
});
