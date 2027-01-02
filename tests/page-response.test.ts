import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { describe, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { inspect } from "node:util";
import { z } from "zod";
import type { AgentResponse, CallOptions, DualeAISDK } from "dualeai";
import { TIMING, type Timing } from "../dist/context.js";
import { connectedSdk } from "../dist/sdk.js";
import { completed, LiveTask, timestamp } from "./support/live-task.ts";
import { startPlatform, TASKS, type Answer } from "./support/platform.ts";
import { problem, ROOTS_LINE } from "./support/shared.ts";

const TASK_ID = "supplier-1042";
const DONE = (status: string): string => `event: done\ndata: {"status":"${status}"}\n\n`;
const UNREACHABLE: Answer = { cut: true };
const refused = (status: number, code: string): Answer => ({ status, json: problem(status, code, "PRIVATE-DETAIL") });

/** The SDK on a platform that gives one answer to each reading of the Task, and the last one again after that. */
async function start(
  t: TestContext,
  answers: (LiveTask | Answer | Promise<never>)[],
  timing: Partial<Timing> = {},
): Promise<{ sdk: DualeAISDK; logged: unknown[][] }> {
  const platform = await startPlatform();
  let asked = 0;
  platform.on("http-bridge", "GET", `${TASKS}/${TASK_ID}`, () => {
    asked += 1;
    const answer = answers[Math.min(asked, answers.length) - 1] ?? UNREACHABLE;
    return answer instanceof LiveTask ? answer.answer : answer;
  });
  const logged: unknown[][] = [];
  const log = (level: string) => (message: string, details?: object) => {
    if (message !== ROOTS_LINE) logged.push([level, message, details]);
  };
  const logger = { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") };
  const { token, endpoint, trustedRootsFile } = platform;
  const sdk = connectedSdk(
    { token, endpoint, trustedRootsFile, logger },
    { ...TIMING, attempts: 2, firstWaitMs: 1, ...timing },
  );
  t.after(async () => {
    await sdk.close();
    await platform.stop();
  });
  return { sdk, logged };
}

/** What the page receives from `toResponse()`, whichever of its two forms the customer's server uses. */
interface Form {
  readonly name: string;
  open(t: TestContext, task: AgentResponse<unknown>, options: CallOptions): Promise<Response>;
}
const forms: Form[] = [
  { name: "toResponse()", open: (_, task, options) => task.toResponse(options) },
  {
    name: "toResponse(res)",
    async open(t, task, options) {
      const { url } = await listen(t, (response) => task.toResponse(response, options));
      return fetch(url);
    },
  },
];

/** Node's own server. `answered` settles with what `toResponse(res)` returns. */
async function listen(
  t: TestContext,
  answer: (response: ServerResponse) => Promise<void>,
): Promise<{ url: string; port: number; answered: Promise<void> }> {
  let settle!: (answered: Promise<void>) => void;
  const answered = new Promise<void>((resolve) => {
    settle = resolve;
  });
  answered.catch(() => undefined);
  const server = createServer((_, response) => {
    settle(answer(response));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, port, answered };
}

/** The blocks of an event stream, one by one, without the comments. */
async function* blocksOf(response: Response): AsyncGenerator<string, void, undefined> {
  assert.ok(response.body !== null);
  let rest = "";
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    rest += text;
    for (let end = rest.indexOf("\n\n"); end !== -1; end = rest.indexOf("\n\n")) {
      const block = rest.slice(0, end + 2);
      rest = rest.slice(end + 2);
      if (!block.startsWith(":")) yield block;
    }
  }
  assert.equal(rest, "", "the stream ends in the middle of a block");
}

async function allBlocks(response: Response): Promise<string[]> {
  const blocks = [];
  for await (const block of blocksOf(response)) blocks.push(block);
  return blocks;
}

/** Resolves when a connection opened after the one of the page has read this much of the text: the page has it too. */
async function shows(sdk: DualeAISDK, text: string): Promise<void> {
  for await (const step of sdk.openTask(TASK_ID).streamText()) if (step === text) return;
}

/** Some seconds, so that the pages of a whole site do not come back at once, and nobody waits long. */
function assertComesBackInSeconds(block: string | undefined): void {
  assert.match(block ?? "", /^retry: \d+\n\n$/);
  const wait = Number(block?.slice("retry: ".length));
  assert.ok(wait >= 1_000 && wait <= 10_000, `the browser comes back after ${wait} ms`);
}

for (const form of forms) {
  describe(form.name, () => {
    test("says failed, and why only in the log, when Duale AI refuses the reading, at once or later", async (t) => {
      for (const before of [[], [new LiveTask().write("So far")]]) {
        const { sdk, logged } = await start(t, [...before, refused(403, "AUTHORIZATION_FAILED")]);
        const page = blocksOf(await form.open(t, sdk.openTask(TASK_ID), {}));
        await page.next();
        for (const lost of before) {
          assert.equal((await page.next()).value, 'data: "So far"\n\n');
          lost.lose();
        }
        assert.equal((await page.next()).value, DONE("failed"));
        assert.equal((await page.next()).done, true);
        assert.equal(logged.filter(([level]) => level === "error").length, 1);
      }
    });

    test("ends without done when Duale AI is lost for good, so that the browser comes back", async (t) => {
      const lost = new LiveTask().write("So far");
      const { sdk } = await start(t, [lost, UNREACHABLE]);
      const page = blocksOf(await form.open(t, sdk.openTask(TASK_ID), {}));
      assertComesBackInSeconds((await page.next()).value ?? undefined);
      assert.equal((await page.next()).value, 'data: "So far"\n\n');
      lost.lose();
      assert.equal((await page.next()).done, true);
    });

    test("answers 200 when Duale AI cannot be reached at the opening, because a browser never retries another status", async (t) => {
      const { sdk } = await start(t, [UNREACHABLE]);
      const response = await form.open(t, sdk.openTask(TASK_ID), {});
      assert.equal(response.status, 200);
      const blocks = await allBlocks(response);
      assert.equal(blocks.length, 1);
      assertComesBackInSeconds(blocks[0]);
    });

    test("ends without done when the SDK closes, so that the browser finds the next one", async (t) => {
      const { sdk, logged } = await start(t, [new LiveTask()]);
      const page = blocksOf(await form.open(t, sdk.openTask(TASK_ID), {}));
      await page.next();
      await sdk.close();
      assert.equal((await page.next()).done, true);
      const late = await form.open(t, sdk.openTask(TASK_ID), {});
      assert.equal(late.status, 200);
      assert.equal((await allBlocks(late)).length, 1);
      // A deploy is no incident.
      assert.deepEqual(
        logged.filter(([level]) => level !== "info"),
        [],
      );
    });

    test("closes the reading at once when the page leaves", async (t) => {
      const duale = new LiveTask().write("So far");
      const { sdk } = await start(t, [duale]);
      const page = blocksOf(await form.open(t, sdk.openTask(TASK_ID), {}));
      await page.next();
      await page.next();
      await page.return();
      await duale.left;
    });

    test("sends signs of life while the Task says nothing", async (t) => {
      const { sdk } = await start(t, [new LiveTask()], { silenceMs: 600 });
      const { body } = await form.open(t, sdk.openTask(TASK_ID), {});
      assert.ok(body !== null);
      const severalComments = /(^:.*\n\n){3}/m;
      let received = "";
      for await (const text of body.pipeThrough(new TextDecoderStream())) {
        received += text;
        if (severalComments.test(received)) break;
      }
      assert.match(received, severalComments);
    });

    test("is never stored, held back, or read as another type", async (t) => {
      for (const answer of [new LiveTask().send(completed("Done.", null)), refused(403, "AUTHORIZATION_FAILED")]) {
        const { sdk } = await start(t, [answer]);
        const { headers } = await form.open(t, sdk.openTask(TASK_ID), {});
        assert.equal(headers.get("content-type"), "text/event-stream");
        // RFC 9111: "no-store" for the caches, "no-transform" for whatever compresses on the way.
        assert.equal(headers.get("cache-control"), "no-store, no-transform");
        assert.equal(headers.get("x-content-type-options"), "nosniff");
        // https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_buffering
        assert.equal(headers.get("x-accel-buffering"), "no");
      }
    });

    test("ends the stream, without done, when the signal of the call aborts", async (t) => {
      const duale = new LiveTask().write("So far");
      const { sdk } = await start(t, [duale]);
      const limit = new AbortController();
      const page = blocksOf(await form.open(t, sdk.openTask(TASK_ID), { signal: limit.signal }));
      await page.next();
      await page.next();
      limit.abort(new Error("time is up"));
      assert.equal((await page.next()).done, true);
      await duale.left;
    });
  });
}

test("sends the whole text at each step, then done", async (t) => {
  const duale = new LiveTask();
  const { sdk } = await start(t, [duale]);
  const response = await sdk.openTask(TASK_ID).toResponse();
  assert.equal(response.status, 200);
  const page = blocksOf(response);
  assertComesBackInSeconds((await page.next()).value ?? undefined);
  duale.write("Two\nlines, ");
  assert.equal((await page.next()).value, 'data: "Two\\nlines, "\n\n');
  duale.write('"quoted" 👩‍💻');
  assert.equal((await page.next()).value, 'data: "Two\\nlines, \\"quoted\\" 👩‍💻"\n\n');
  duale.send(completed('Two\nlines, "quoted" 👩‍💻', null));
  assert.equal((await page.next()).value, DONE("completed"));
  assert.equal((await page.next()).done, true);
});

test("sends the final text when no piece came before it, or when it differs from them", async (t) => {
  for (const pieces of [[], ["Draft"]]) {
    const duale = new LiveTask();
    for (const piece of pieces) duale.write(piece);
    const { sdk } = await start(t, [duale.send(completed("Final.", null))]);
    const blocks = await allBlocks(await sdk.openTask(TASK_ID).toResponse());
    assert.deepEqual(blocks.slice(-2), ['data: "Final."\n\n', DONE("completed")]);
  }
});

test("sends the checked result alone when a schema is given", async (t) => {
  const duale = new LiveTask().write('{"supplier":');
  const { sdk } = await start(t, [duale]);
  const task = sdk.openTask(TASK_ID, { result: z.object({ supplier: z.string() }) });
  const page = allBlocks(await task.toResponse());
  await shows(sdk, '{"supplier":');
  duale.send(completed(null, { supplier: "Acme", later: 1 }));
  const [, ...blocks] = await page;
  assert.deepEqual(blocks, ['data: {"supplier":"Acme"}\n\n', DONE("completed")]);
});

test("says failed, and nothing of the result, when it does not match the schema", async (t) => {
  const { sdk, logged } = await start(t, [new LiveTask().send(completed(null, { supplier: "PRIVATE-RESULT" }))]);
  const task = sdk.openTask(TASK_ID, { result: z.object({ supplier: z.literal("Acme") }) });
  const [, ...blocks] = await allBlocks(await task.toResponse());
  assert.deepEqual(blocks, [DONE("failed")]);
  assert.equal(logged.length, 1);
  assert.doesNotMatch(inspect(logged, { depth: null, showHidden: true }), /PRIVATE-RESULT/);
});

test("says only the status of a Task that failed or was stopped", async (t) => {
  const ends = {
    failed: { type: "task.error", timestamp, data: problem(429, "BILLING_LIMIT_EXCEEDED", "PRIVATE-DETAIL") },
    stopped: { type: "task.stopped", timestamp, cause: "stop_request", reason: "PRIVATE-REASON" },
  };
  for (const [status, end] of Object.entries(ends)) {
    const { sdk } = await start(t, [new LiveTask().write("So far").send(end)]);
    const [, ...blocks] = await allBlocks(await sdk.openTask(TASK_ID).toResponse());
    assert.equal(blocks.at(-1), DONE(status));
    assert.deepEqual(
      blocks.slice(0, -1).filter((block) => block !== 'data: "So far"\n\n'),
      [],
    );
  }
});

test("toResponse() throws the reason of a signal that aborts before the first answer", async (t) => {
  const { sdk } = await start(t, [new LiveTask()]);
  const reason = new Error("time is up");
  const options = { signal: AbortSignal.abort(reason) };
  await assert.rejects(sdk.openTask(TASK_ID).toResponse(options), reason);
  // The server can still choose its own answer.
  const { url } = await listen(t, async (response) => {
    await assert.rejects(sdk.openTask(TASK_ID).toResponse(response, options), reason);
    response.writeHead(503).end();
  });
  assert.equal((await fetch(url)).status, 503);
});

test("toResponse(res) ends the answer, then throws the reason of its signal", async (t) => {
  const { sdk } = await start(t, [new LiveTask()]);
  const [limit, reason] = [new AbortController(), new Error("time is up")];
  const { url, answered } = await listen(t, (target) =>
    sdk.openTask(TASK_ID).toResponse(target, { signal: limit.signal }),
  );
  const page = await fetch(url);
  limit.abort(reason);
  await page.text();
  await assert.rejects(answered, reason);
});

test("a page that reads slowly gets the newest text, not the ones that it missed", async (t) => {
  const duale = new LiveTask();
  const { sdk } = await start(t, [duale]);
  const { body } = await sdk.openTask(TASK_ID).toResponse();
  assert.ok(body !== null);
  // Read without a pipe, which would ask for the next text ahead of the page.
  const reader = body.getReader();
  await reader.read();
  duale.write("One").write(", two").write(", three");
  await shows(sdk, "One, two, three");
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: "One, two, three"\n\n');
  await reader.cancel();
});

test("a text that arrives in many small pieces is not sent whole for each of them", async (t) => {
  const duale = new LiveTask();
  const { sdk } = await start(t, [duale], { stepMs: 1_000 });
  const page = allBlocks(await sdk.openTask(TASK_ID).toResponse());
  const whole = "x".repeat(60);
  for (let count = 1; count <= whole.length; count += 1) {
    duale.write("x");
    await shows(sdk, whole.slice(0, count));
  }
  duale.send(completed(whole, null));
  const blocks = await page;
  assert.equal(blocks.at(-2), `data: "${whole}"\n\n`);
  assert.ok(blocks.length > 2 && blocks.length < whole.length / 2, `${blocks.length} messages`);
});

test("says done once the Task ends, without the pause between two messages", async (t) => {
  const duale = new LiveTask().write("So far");
  // Longer than any test may take.
  const { sdk } = await start(t, [duale], { stepMs: 120_000 });
  const page = blocksOf(await sdk.openTask(TASK_ID).toResponse());
  await page.next();
  assert.equal((await page.next()).value, 'data: "So far"\n\n');
  duale.write(", and more").send(completed("So far, and more", null));
  assert.equal((await page.next()).value, 'data: "So far, and more"\n\n');
  assert.equal((await page.next()).value, DONE("completed"));
});

test("toResponse(res) waits for a page that reads slowly", async (t) => {
  const duale = new LiveTask();
  const { sdk } = await start(t, [duale], { stepMs: 1 });
  let target: ServerResponse | undefined;
  const { port, answered } = await listen(t, (response) => {
    target = response;
    return sdk.openTask(TASK_ID).toResponse(response);
  });
  const socket = connect(port, "127.0.0.1", () => {
    socket.pause();
    socket.write("GET / HTTP/1.1\r\nhost: page.test\r\nconnection: close\r\n\r\n");
  });
  // More than the connection holds by itself: the rest waits in this process.
  const text = "x".repeat(5_000_000);
  duale.write(text);
  while (target?.writableNeedDrain !== true) await sleep(1);
  const waiting = target.writableLength;
  duale.write("y");
  await shows(sdk, `${text}y`);
  await sleep(30); // many times the pause between two messages
  assert.ok(target.writableLength <= waiting, "a second text waits behind the first");
  duale.send(completed(`${text}y`, null));
  let received = "";
  socket.setEncoding("utf8");
  for await (const part of socket) received += String(part);
  await answered;
  assert.ok(received.includes(`data: "${text}y"\n\n`), "the final text is whole");
  assert.ok(received.includes(DONE("completed")));
});

test("toResponse(res) resolves when the page leaves, whenever it does", async (t) => {
  const duale = { "before Duale AI answers": new Promise<never>(() => undefined), "after that": new LiveTask() };
  for (const [when, answer] of Object.entries(duale)) {
    await t.test(when, async () => {
      const { sdk } = await start(t, [answer]);
      const { url, answered } = await listen(t, (target) => sdk.openTask(TASK_ID).toResponse(target));
      const response = await fetch(url);
      await response.body?.cancel();
      await answered;
    });
  }
  await t.test("while it reads slowly", async () => {
    const { sdk } = await start(t, [new LiveTask().write("x".repeat(5_000_000))]);
    let target: ServerResponse | undefined;
    const { url, answered } = await listen(t, (response) => {
      target = response;
      return sdk.openTask(TASK_ID).toResponse(response);
    });
    const response = await fetch(url);
    while (target?.writableNeedDrain !== true) await sleep(1);
    await response.body?.cancel();
    await answered;
  });
  await t.test("before the call", async () => {
    const { sdk } = await start(t, [new LiveTask()]);
    const { url, answered } = await listen(t, async (target) => {
      await new Promise<void>((resolve) => {
        target.once("close", resolve);
        target.destroy();
      });
      await sdk.openTask(TASK_ID).toResponse(target);
    });
    await assert.rejects(fetch(url));
    await answered;
  });
});
