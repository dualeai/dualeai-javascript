import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { resolveConfig } from "../dist/config.js";
import { Context, type Timing, TIMING } from "../dist/context.js";
import { abortable, call, followTask, wait } from "../dist/events/client.js";
import type { CallSettings } from "../dist/events/client.js";
import { httpTransport, refusedOutside } from "../dist/events/http-transport.js";
import type { OutgoingRequest, Transport } from "../dist/events/transport.js";
import { BusinessError, DualeAIAuthError, DualeAIConnectionError, DualeAIError } from "../dist/exceptions.js";
import { type TaskEvent } from "./support/live-task.ts";
import { startPlatform, TASKS, type Answer } from "./support/platform.ts";
import { problem as problemDetails, timersLeft } from "./support/shared.ts";

const taskId = "order-1042-attempt-1";
const timing: Timing = {
  attempts: 3,
  callMs: 5_000,
  silenceMs: 5_000,
  firstWaitMs: 1,
  lastWaitMs: 4,
  crowdedWaitMs: 1,
  documentPollMs: 1,
  stepMs: 1,
  closeMs: 1,
  heldMs: 1,
  host: TIMING.host,
};
const tooManyCalls = () => assert.fail("one request too many");

/** An SDK whose platform gives these answers, one for each request. */
function sdk(answers: ((signal: AbortSignal) => Response | Promise<Response>)[], waits: Partial<Timing> = {}) {
  const requests: OutgoingRequest[] = [];
  const transport: Transport = {
    async send(_service, request, signal) {
      requests.push(request({ tenantId: "acme", agentId: "stock-desk" }));
      return (answers[requests.length - 1] ?? tooManyCalls)(signal);
    },
    put: tooManyCalls,
    prepare: () => Promise.resolve(),
    close: () => undefined,
  };
  const lines: string[] = [];
  const write = (level: string) => () => void lines.push(level);
  const log = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
  const context = new Context({ transport, log, timing: { ...timing, ...waits } });
  return {
    context,
    requests,
    lines,
    close: (error: DualeAIError) => {
      context.close(error);
    },
  };
}
const json = (status: number, body: unknown) => () => Response.json(body, { status });
const text = (status: number, body: string | null) => () => new Response(body, { status });
const unreachable = (): never => {
  throw new DualeAIConnectionError("Duale AI cannot be reached.", { retryable: true });
};
/** The answer never comes. As the real transport does, it gives up with the reason of the signal. */
const silence = (signal: AbortSignal) => abortable(new Promise<Response>(() => undefined), signal);
/** The same, once the time limit has passed. */
const noAnswer = (pass: (ms: number) => void, limitMs: number) => (signal: AbortSignal) => {
  pass(limitMs);
  signal.throwIfAborted();
  return assert.fail("the SDK still waits");
};

const WRONG_DATE = '{"type":"https://iana.org/assignments/http-problem-types#date"}';
const problem = (status: number, code: string, more: object = {}) =>
  json(status, { ...problemDetails(status, code, "What happened."), ...more });

async function failure<T extends DualeAIError>(
  promise: Promise<unknown>,
  type: abstract new (...args: never[]) => T,
): Promise<T> {
  const error: unknown = await promise.then(
    () => assert.fail("no error"),
    (reason: unknown) => reason,
  );
  assert(error instanceof type, `${String(error)} is no ${type.name}`);
  return error;
}

const facts = ({ code, retryable, taskId, traceId }: DualeAIError) => ({ code, retryable, taskId, traceId });

/**
 * The timers that still run after `work`, and the listeners that it leaves on any signal that can still abort: the SDK
 * listens to signals of its own, made from the one of the caller.
 */
async function leftBy(work: () => Promise<void>): Promise<{ timers: number; listeners: number }> {
  const held = new Map<AbortSignal, Set<unknown>>();
  const [every, own] = [EventTarget.prototype, AbortSignal.prototype];
  own.addEventListener = function (this: AbortSignal, ...args: Parameters<EventTarget["addEventListener"]>) {
    held.set(this, (held.get(this) ?? new Set()).add(args[1]));
    every.addEventListener.apply(this, args);
  };
  own.removeEventListener = function (this: AbortSignal, ...args: Parameters<EventTarget["removeEventListener"]>) {
    held.get(this)?.delete(args[1]);
    every.removeEventListener.apply(this, args);
  };
  try {
    const timers = await timersLeft(work);
    const listeners = [...held].reduce((sum, [signal, { size }]) => (signal.aborted ? sum : sum + size), 0);
    return { timers, listeners };
  } finally {
    // Those of every `EventTarget` again.
    Reflect.deleteProperty(own, "addEventListener");
    Reflect.deleteProperty(own, "removeEventListener");
  }
}

/**
 * Runs `work` on a clock of its own, so that no test waits. A wait between two tries ends at once, and `waits` keeps it.
 * A time limit, `callMs` or `silenceMs`, ends when `pass` moves the clock that far.
 */
async function onClock(work: (waits: readonly number[], pass: (ms: number) => void) => Promise<void>): Promise<void> {
  const { setTimeout: start, clearTimeout: clear } = globalThis;
  const limits = new Map<unknown, { readonly at: number; readonly run: () => void }>();
  const waits: number[] = [];
  let now = 0;
  Object.assign(globalThis, {
    setTimeout: (run: () => void, ms: number) => {
      if (ms !== timing.callMs && ms !== timing.silenceMs) {
        waits.push(ms);
        return start(run, 0);
      }
      const limit = {};
      limits.set(limit, { at: now + ms, run });
      return limit;
    },
    clearTimeout: (timer: ReturnType<typeof start> | undefined) => {
      if (!limits.delete(timer)) clear(timer);
    },
  });
  try {
    await work(waits, (ms) => {
      now += ms;
      for (const [limit, { at, run }] of limits) {
        if (at <= now && limits.delete(limit)) run();
      }
    });
  } finally {
    Object.assign(globalThis, { setTimeout: start, clearTimeout: clear });
  }
}

describe("call", () => {
  const post = () => ({ method: "POST", path: TASKS, body: { a: 1 } }) as const;
  const settings = (more: Partial<CallSettings<unknown>> = {}): CallSettings<unknown> => ({
    read: (value) => value,
    taskId,
    signal: undefined,
    ...more,
  });
  /** Without the random part, which is under `firstWaitMs`. */
  const inSeconds = (ms: number) => Math.floor(ms / 1_000);

  it("sends the request, reads the answer, and gives nothing for an answer without a body", async () => {
    const { context, requests } = sdk([json(200, { b: 2 }), text(202, null)]);
    assert.deepEqual(await call(context, "http-bridge", post, settings()), { b: 2 });
    assert.equal(await call(context, "http-bridge", post, settings({ read: null })), undefined);
    assert.deepEqual(requests, [post(), post()]);
  });

  it("sends a request again until Duale AI answers", async () => {
    const { context, requests } = sdk([unreachable, problem(503, "SERVICE_UNAVAILABLE"), json(200, 1)]);
    assert.equal(await call(context, "http-bridge", post, settings()), 1);
    assert.equal(requests.length, 3);
  });

  it("gives up after its last try, with an error that can be retried and names the Task", async () => {
    const { context, requests } = sdk([unreachable, unreachable, unreachable]);
    const error = await failure(call(context, "http-bridge", post, settings()), DualeAIConnectionError);
    assert.deepEqual(facts(error), { code: null, retryable: true, taskId, traceId: null });
    assert.equal(requests.length, timing.attempts);
  });

  it("sends a request again when no answer comes in time", async () => {
    await onClock(async (_, pass) => {
      const { context, requests } = sdk([noAnswer(pass, timing.callMs), json(200, 1)]);
      assert.equal(await call(context, "libraries", post, settings()), 1);
      assert.equal(requests.length, 2);
    });
  });

  it("says which field was refused and why, and does not send the request again", async () => {
    const traceId = "0123456789abcdef0123456789abcdef";
    const refused = problem(422, "VALIDATION_ERROR", {
      detail: "Request validation failed for 1 field(s)",
      errors: [{ message: "String should have at most 100000 characters", details: "d", field: "body.objective" }],
      retryable: false,
      trace_id: traceId,
      added_later: 1,
    });
    const { context, requests } = sdk([refused]);
    const error = await failure(call(context, "http-bridge", post, settings()), BusinessError);
    assert.match(error.message, /body\.objective: String should have at most 100000 characters/);
    assert.deepEqual(facts(error), { code: "VALIDATION_ERROR", retryable: false, taskId, traceId });
    assert.deepEqual(error.problemDetails, {
      status: 422,
      title: "Refused",
      detail: "Request validation failed for 1 field(s)",
      errorCode: "VALIDATION_ERROR",
      errors: [{ message: "String should have at most 100000 characters", details: "d", field: "body.objective" }],
      retryable: false,
      retryAfterSeconds: null,
      ownerActionRequired: null,
      errorCategory: null,
      traceId,
    });
    assert.equal(requests.length, 1);
  });

  it("tells a refused credential, a refused request and an outage apart", async () => {
    const cases = [
      [problem(401, "AUTHENTICATION_FAILED"), DualeAIAuthError, "AUTHENTICATION_FAILED", false],
      [problem(403, "AUTHORIZATION_FAILED"), DualeAIAuthError, "AUTHORIZATION_FAILED", false],
      // It quotes the refusal of a wrong clock.
      [problem(400, "BAD_REQUEST", { detail: WRONG_DATE }), BusinessError, "BAD_REQUEST", false],
      [problem(404, "NOT_FOUND"), BusinessError, "NOT_FOUND", false],
      [text(415, "unsupported"), BusinessError, null, false],
      [problem(500, "INTERNAL_ERROR", { retryable: false }), DualeAIConnectionError, "INTERNAL_ERROR", false],
    ] as const;
    for (const [answer, type, code, retryable] of cases) {
      const { context, requests } = sdk([answer]);
      const error = await failure(call<unknown>(context, "http-bridge", post, settings()), type);
      assert.deepEqual(facts(error), { code, retryable, taskId, traceId: null });
      assert.equal(requests.length, 1);
    }
  });

  it("waits after too many requests, even when the answer calls them final", async () => {
    // The first one comes from the edge of Duale AI, which knows nothing of the encryption.
    const atTheEdge = (): never => {
      throw refusedOutside(new Response("error code: 1015", { status: 429 }));
    };
    const final = problem(429, "RATE_LIMIT_EXCEEDED", { retryable: false });
    const { context } = sdk([atTheEdge, text(429, null), final, json(200, 1)], { attempts: 4, crowdedWaitMs: 9_000 });
    await onClock(async (waits) => {
      assert.equal(await call(context, "http-bridge", post, settings()), 1);
      assert.deepEqual(waits.map(inSeconds), [9, 9, 9]);
    });
  });

  it("waits longer after each failure, up to its longest wait", async () => {
    const answers = Array.from({ length: 5 }, () => unreachable);
    const { context } = sdk(answers, { attempts: 5, firstWaitMs: 1_000, lastWaitMs: 4_000 });
    await onClock(async (waits) => {
      await failure(call(context, "http-bridge", post, settings()), DualeAIConnectionError);
      const [first = 0, second = 0] = waits.map(inSeconds);
      assert.ok(first < second, waits.join());
      assert.equal(Math.max(...waits.map(inSeconds)), 4);
    });
  });

  it("waits as long as Duale AI asks", async () => {
    const { context } = sdk([problem(503, "SERVICE_UNAVAILABLE", { retry_after_seconds: 7 }), json(200, 1)]);
    await onClock(async (waits) => {
      assert.equal(await call(context, "http-bridge", post, settings()), 1);
      assert.deepEqual(waits.map(inSeconds), [7]);
    });
  });

  it("throws at once when the wait is too long, and says how long", async () => {
    const { context, requests } = sdk([problem(429, "RATE_LIMIT_EXCEEDED", { retry_after_seconds: 3_600 })]);
    const error = await failure(call(context, "http-bridge", post, settings()), DualeAIConnectionError);
    assert.match(error.message, /3600 s/);
    assert.deepEqual(facts(error), { code: "RATE_LIMIT_EXCEEDED", retryable: true, taskId, traceId: null });
    assert.equal(error.problemDetails?.retryAfterSeconds, 3_600);
    assert.equal(requests.length, 1);
  });

  it("does not ask again for an answer that it cannot read, and does not quote it", async () => {
    const { context, requests } = sdk([text(200, "secret answer")]);
    const error = await failure(call(context, "http-bridge", post, settings()), DualeAIConnectionError);
    assert.deepEqual(facts(error), { code: null, retryable: false, taskId, traceId: null });
    assert(![error.message, error.stack, String(error.cause)].join().includes("secret"));
    assert.equal(requests.length, 1);
  });

  it("lets a bug through as it is", async () => {
    const fault = new RangeError("a fault");
    const read = () => {
      throw fault;
    };
    await assert.rejects(call(sdk([json(200, 1)]).context, "http-bridge", post, settings({ read })), fault);
  });

  it("gives each Task its own error when several calls fail for one reason", async () => {
    const shared = new DualeAIAuthError("The token is refused.", {});
    const fails = () => Promise.reject(shared);
    const { context } = sdk([fails, fails]);
    const ids = ["order-1-attempt-1", "order-2-attempt-1"];
    const calls = ids.map((id) =>
      failure(call(context, "http-bridge", post, settings({ taskId: id })), DualeAIAuthError),
    );
    assert.deepEqual(
      (await Promise.all(calls)).map((error) => error.taskId),
      ids,
    );
  });

  it("ends with the reason of the signal, before the request, during it, and between two tries", async () => {
    // The very same one, even when the caller cancels its other Tasks with the error of the first that failed.
    const reason = new DualeAIError("Another Task failed.", {});
    const none = sdk([]);
    const refused = call(none.context, "http-bridge", post, settings({ signal: AbortSignal.abort(reason) }));
    assert.equal(await refused.catch((error: unknown) => error), reason);
    assert.equal(none.requests.length, 0);
    for (const answer of [silence, unreachable]) {
      const controller = new AbortController();
      const { context } = sdk([answer], { firstWaitMs: 60_000, lastWaitMs: 60_000 });
      const left = await leftBy(async () => {
        const pending = call(context, "http-bridge", post, settings({ signal: controller.signal }));
        await wait(5, new AbortController().signal);
        controller.abort(reason);
        assert.equal(await pending.catch((error: unknown) => error), reason);
      });
      assert.deepEqual(left, { timers: 0, listeners: 0 });
    }
  });

  it("leaves no timer and no listener after an answer", async () => {
    const { signal } = new AbortController();
    const { context } = sdk([unreachable, json(200, 1)]);
    const left = await leftBy(async () => {
      await call(context, "http-bridge", post, settings({ signal }));
    });
    assert.deepEqual(left, { timers: 0, listeners: 0 });
  });

  it("ends when the SDK closes, with the Task in the error, and announces no other try", async () => {
    const { context, close, lines } = sdk([silence]);
    const pending = failure(call(context, "http-bridge", post, settings()), DualeAIError);
    close(new DualeAIError("The SDK is closed.", { retryable: true }));
    const error = await pending;
    assert.equal(error.message, "The SDK is closed.");
    assert.equal(error.taskId, taskId);
    assert.deepEqual(lines, []);
  });
});

const time = "2026-12-27T10:00:00Z";
const delta = (sequence: number): TaskEvent => ({ type: "content.delta", delta: "a", generation: 1, sequence });
const last: TaskEvent = { type: "task.completed", timestamp: time, result: { completion: "aa", validated_data: null } };
/** One event as Duale AI writes it. */
const block = (id: string, event: TaskEvent | { type: string }) =>
  `id: ${id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
const heartbeat = ": heartbeat\n\n";

/** One connection to a Task. It stays open, like the real one, until the test cuts it or the SDK leaves. */
function connection(...blocks: string[]) {
  const bytes = new TextEncoder();
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let open = true;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      stream = controller;
    },
  });
  for (const text of ["retry: 3000\n\n", ...blocks]) stream?.enqueue(bytes.encode(text));
  return {
    answer: (signal: AbortSignal) => {
      signal.addEventListener("abort", () => {
        if (open) stream?.error(signal.reason);
        open = false;
      });
      return new Response(body);
    },
    /** As after a clean stop of the server. */
    cut: () => {
      open = false;
      stream?.close();
    },
    isOpen: () => open,
  };
}
const cutAfter = (...blocks: string[]) => {
  const one = connection(...blocks);
  one.cut();
  return one.answer;
};
/**
 * A connection that gives a sign of life after each of these silences, then is cut. The next silence starts when the SDK
 * waits for a block.
 */
function living(pass: (ms: number) => void, ...silences: number[]) {
  let left = false;
  return {
    answer: (signal: AbortSignal) => {
      const body = new ReadableStream<Uint8Array>(
        {
          pull: (stream) => {
            const ms = silences.shift();
            if (ms === undefined) {
              stream.close();
              return;
            }
            pass(ms);
            left = signal.aborted;
            if (left) stream.error(signal.reason);
            else stream.enqueue(new TextEncoder().encode(heartbeat));
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(body);
    },
    /** The SDK closed it, before the cut. */
    wasLeft: () => left,
  };
}
/** Every event of the Task, the last one too. */
async function read(context: Context, signal?: AbortSignal): Promise<TaskEvent[]> {
  const events: TaskEvent[] = [];
  const end = await followTask(context, { taskId, signal }, (event) => void events.push(event));
  return [...events, end];
}
const soon = (ms = 5) => wait(ms, new AbortController().signal);

describe("the events of a Task", () => {
  it("come once and in order, then the connection closes, though the server left it open", async () => {
    const stream = connection(block("7:1", delta(0)), heartbeat, block("7:2", delta(1)), block("9:1", last));
    const { context, requests } = sdk([stream.answer]);
    assert.deepEqual(await read(context), [delta(0), delta(1), last]);
    assert.equal(stream.isOpen(), false);
    assert.deepEqual(requests, [{ method: "GET", path: `${TASKS}/${taskId}`, lastEventId: undefined }]);
  });

  it("go on after the last one when the connection is cut, whatever the way", async (t: TestContext) => {
    const platform = await startPlatform();
    const { endpoint, token, trustedRootsFile } = platform;
    const transport = httpTransport(resolveConfig({ endpoint, token, trustedRootsFile }));
    t.after(() => platform.stop());
    const arrived = Promise.withResolvers<undefined>();
    async function* broken() {
      yield block("7:1", delta(0));
      await arrived.promise;
      throw new Error("the network is gone");
    }
    const answers: Answer[] = [
      { events: broken() },
      { events: [block("8:1", delta(1))] },
      { cut: true },
      { events: [block("9:1", last)] },
    ];
    platform.on("http-bridge", "GET", `${TASKS}/${taskId}`, () => answers.shift() ?? tooManyCalls());
    const events: TaskEvent[] = [];
    const { timing, log } = sdk([]).context;
    const end = await followTask(new Context({ transport, timing, log }), { taskId, signal: undefined }, (event) => {
      events.push(event);
      arrived.resolve(undefined);
    });
    assert.deepEqual([...events, end], [delta(0), delta(1), last]);
    assert.deepEqual(
      platform.received.map(({ headers }) => headers["last-event-id"]),
      [undefined, "7:1", "8:1", "8:1"],
    );
  });

  it("are the same wherever the connection cuts them, however slowly a long one comes", async () => {
    const accented: TaskEvent = { type: "content.delta", delta: "été 🚚", generation: 1, sequence: 0 };
    const text = ["retry: 3000\n\n", block("7:1", accented), heartbeat, block("9:1", last)].join("");
    const bytes = new TextEncoder().encode(text);
    await onClock(async (_, pass) => {
      for (const size of [1, 2, 3, bytes.length]) {
        let at = 0;
        const slow = (signal: AbortSignal) => {
          const pull = (stream: ReadableStreamDefaultController<Uint8Array>) => {
            pass(timing.silenceMs * 0.6);
            signal.throwIfAborted();
            if (at < bytes.length) stream.enqueue(bytes.slice(at, (at += size)));
            else stream.close();
          };
          return new Response(new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 }));
        };
        assert.deepEqual(await read(sdk([slow]).context), [accented, last]);
      }
    });
  });

  it("skip an event that this version does not know, and keep its number", async () => {
    const { context, requests } = sdk([
      cutAfter(block("7:1", { type: "task.paused" }), "id: 7:2\nevent: later\ndata: not JSON\n\n"),
      cutAfter(block("9:1", last)),
    ]);
    assert.deepEqual(await read(context), [last]);
    assert.equal(requests[1]?.lastEventId, "7:2");
  });

  it("stop with an error after connections that die at once, or that give no sign of life", async () => {
    await onClock(async (_, pass) => {
      for (const answer of [() => cutAfter(), () => living(pass, timing.silenceMs).answer]) {
        const answers = Array.from({ length: timing.attempts }, answer);
        const { context, requests } = sdk(answers);
        const error = await failure(read(context), DualeAIConnectionError);
        assert.deepEqual(facts(error), { code: null, retryable: true, taskId, traceId: null });
        assert.equal(requests.length, timing.attempts);
      }
    });
  });

  it("go on through any number of cuts when each connection brings an event or a sign of life", async () => {
    for (const one of [() => heartbeat, (i: number) => block(`${i + 1}:1`, delta(i))]) {
      const cuts = Array.from({ length: timing.attempts * 4 }, (_, i) => cutAfter(one(i)));
      const { context, requests } = sdk([...cuts, cutAfter(block("99:1", last))]);
      assert.deepEqual((await read(context)).at(-1), last);
      assert.equal(requests.length, cuts.length + 1);
    }
  });

  it("are asked for again after a silence, which a comment ends", async () => {
    await onClock(async (_, pass) => {
      const alive = living(pass, ...Array.from({ length: 5 }, () => timing.silenceMs * 0.6));
      const silent = living(pass, timing.silenceMs);
      const { context, requests } = sdk([alive.answer, silent.answer, cutAfter(block("9:1", last))]);
      assert.deepEqual(await read(context), [last]);
      assert.equal(requests.length, 3);
      assert.deepEqual([alive.wasLeft(), silent.wasLeft()], [false, true]);
    });
  });

  it("are asked for again when no answer comes", async () => {
    await onClock(async (_, pass) => {
      const { context, requests } = sdk([noAnswer(pass, timing.silenceMs), cutAfter(block("9:1", last))]);
      assert.deepEqual(await read(context), [last]);
      assert.equal(requests.length, 2);
    });
  });

  it("are refused when a known one is wrong, without its content", async () => {
    const { context } = sdk([connection('id: 7:1\nevent: content.delta\ndata: {"delta":"secret"}\n\n').answer]);
    const error = await failure(read(context), DualeAIConnectionError);
    assert.deepEqual(facts(error), { code: null, retryable: false, taskId, traceId: null });
    assert(!`${error.message}${error.stack ?? ""}`.includes("secret"));
  });

  it("give the data of a result whole, however deep it is", async () => {
    const data = `${'{"a":['.repeat(2_000)}1${"]}".repeat(2_000)}`;
    const result = { completion: null, validated_data: JSON.parse(data) as unknown };
    const [end] = await read(sdk([connection(block("9:1", { ...last, result })).answer]).context);
    assert.equal(JSON.stringify(end?.["result"]), JSON.stringify(result));
  });

  it("stop by the signal, which closes the connection at once and leaves no timer and no listener", async () => {
    const reason = { any: "value" };
    const controller = new AbortController();
    const stream = connection();
    const { context } = sdk([stream.answer]);
    const left = await leftBy(async () => {
      const reading = read(context, controller.signal).catch((error: unknown) => error);
      await soon();
      assert.equal(stream.isOpen(), true);
      controller.abort(reason);
      assert.equal(stream.isOpen(), false);
      assert.equal(await reading, reason);
    });
    assert.deepEqual(left, { timers: 0, listeners: 0 });
  });

  it("stop when the SDK closes, with the Task in the error", async () => {
    const stream = connection();
    const { context, close } = sdk([stream.answer]);
    const reading = failure(read(context), DualeAIError);
    await soon();
    close(new DualeAIError("The SDK is closed.", {}));
    const error = await reading;
    assert.deepEqual([error.message, error.taskId], ["The SDK is closed.", taskId]);
    assert.equal(stream.isOpen(), false);
    await failure(read(context), DualeAIError);
  });
});
