import type { Context } from "./context.js";
import { abortable, eitherSignal, settlesWithin, taskFailure, wait } from "./events/client.js";
import type { TaskEnd } from "./events/client.js";
import { textSteps } from "./events/text.js";
import { DualeAIError } from "./exceptions.js";
import type { ResultReader } from "./result-schema.js";
import type { ServerResponseLike } from "./types.js";

/** When the stream ends without `done`, the browser asks again after this wait. */
const RETURN_MS = 3_000;
/** A comment, which `EventSource` skips. */
const SIGN_OF_LIFE = ":\n\n";
const HEADERS = {
  "content-type": "text/event-stream",
  // The text belongs to one person, so no cache keeps it. A proxy or a middleware that compresses holds messages back.
  "cache-control": "no-store, no-transform",
  // The same for the proxies that follow nginx.
  "x-accel-buffering": "no",
  "x-content-type-options": "nosniff",
};

/** `toResponse()`: the Task as a page reads it with `EventSource`. */
export function pageResponse(
  context: Context,
  taskId: string,
  reader: ResultReader<unknown>,
  given: AbortSignal | undefined,
): Response {
  given?.throwIfAborted();
  const left = new AbortController();
  const blocks = pageBlocks(context, taskId, reader, eitherSignal(left.signal, given));
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await blocks.next();
        if (done === true) controller.close();
        else controller.enqueue(encoder.encode(value));
      },
      cancel() {
        left.abort();
      },
    },
    // Nothing is prepared ahead: a slow reader gets the newest text, not the ones that it missed.
    { highWaterMark: 0 },
  );
  return new Response(body, { headers: HEADERS });
}

/** `toResponse(res)`: the same, for Express and Node's own server. Resolves once the answer ends or the page leaves. */
export async function pageResponseTo(
  target: ServerResponseLike,
  context: Context,
  taskId: string,
  reader: ResultReader<unknown>,
  given: AbortSignal | undefined,
): Promise<void> {
  if (target.destroyed) return;
  given?.throwIfAborted();
  const left = new AbortController();
  target.once("close", () => {
    left.abort();
  });
  const signal = eitherSignal(left.signal, given);
  target.writeHead(200, HEADERS);
  for await (const block of pageBlocks(context, taskId, reader, signal)) {
    if (target.write(block)) continue;
    const drained = new Promise<void>((resolve) => target.once("drain", resolve));
    // After an abort, the blocks end by themselves.
    await abortable(drained, signal).catch(() => undefined);
  }
  target.end();
  given?.throwIfAborted();
}

/**
 * What the page receives. Never says more than the text, the checked result and the status: the rest goes to the log.
 * After a failure that can pass, it ends without `done`, so that the browser asks again.
 */
async function* pageBlocks(
  context: Context,
  taskId: string,
  reader: ResultReader<unknown>,
  signal: AbortSignal,
): AsyncGenerator<string, void, undefined> {
  yield `retry: ${RETURN_MS}\n\n`;
  // Under 10 seconds: a server of Bun cuts an answer that is silent that long, and most proxies cut one after 60.
  const lifeMs = context.timing.silenceMs / 12;
  let end: TaskEnd | null = null;
  let sent: string | null = null;
  try {
    const steps = textSteps(context, taskId, signal);
    while (end === null) {
      const next = steps.next();
      while (!(await settlesWithin(next, lifeMs))) yield SIGN_OF_LIFE;
      const { done, value } = await next;
      if (done === true) {
        ({ end } = value);
      } else if (reader.isText) {
        sent = JSON.stringify(value);
        yield `data: ${sent}\n\n`;
        await wait(context.timing.stepMs, signal);
      }
    }
  } catch (error) {
    if (signal.aborted || context.closed.aborted) return;
    if (error instanceof DualeAIError && error.retryable) {
      context.log.warn("toResponse() lost Duale AI: the page asks again by itself.", { taskId, error });
      return;
    }
    context.log.error("toResponse() could not follow the Task to its end.", { taskId, error });
  }
  let status = end?.type === "task.stopped" ? "stopped" : "failed";
  if (end?.type === "task.error") context.log.warn("The Task failed.", { taskId, error: taskFailure(end, taskId) });
  if (end?.type === "task.completed") {
    try {
      const result = JSON.stringify(await reader.read(end.result, taskId));
      if (result !== sent) yield `data: ${result}\n\n`;
      status = "completed";
    } catch {
      // The error can quote the result, so the log only says where to read it.
      context.log.warn("The result of the Task does not pass the check of its schema: `result()` says why.", {
        taskId,
      });
    }
  }
  yield `event: done\ndata: ${JSON.stringify({ status })}\n\n`;
}
