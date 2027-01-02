import type { Context } from "../context.js";
import { eitherSignal, followTask, wait } from "./client.js";
import type { TaskEnd } from "./client.js";

/** The end of a Task, and the last text that came before it. */
interface LastStep {
  readonly end: TaskEnd;
  readonly shown: string;
}

/**
 * The whole text so far, each time it changes. After a step, the next one waits for `stepMs`: the pieces that come
 * meanwhile make one step. No step comes once the Task has ended: its result is the final text.
 */
export async function* textSteps(
  context: Context,
  taskId: string,
  given: AbortSignal | undefined,
  stepMs: number,
): AsyncGenerator<string, LastStep, undefined> {
  const left = new AbortController();
  let generation = 0;
  /** By position, since they can cross. */
  let pieces: string[] = [];
  let text = "";
  let changed = Promise.withResolvers<undefined>();
  const ending = followTask(context, { taskId, signal: eitherSignal(left.signal, given) }, (event) => {
    if (event.generation < generation) return;
    // A new attempt replaces the text of the one before.
    if (event.generation > generation) [pieces, text] = [[], ""];
    generation = event.generation;
    if (event.type === "content.delta") {
      const isLast = event.sequence >= pieces.length;
      pieces[event.sequence] = event.delta;
      // Joining all of them each time would cost more and more in a long answer.
      text = isLast ? text + event.delta : pieces.join("");
    }
    changed.resolve(undefined);
  });
  // Heard once: a race with `ending` at each step would keep something of every step until the end.
  const over = new AbortController();
  const end = (): void => {
    changed.resolve(undefined);
    over.abort();
  };
  ending.then(end, end);
  let shown = "";
  /** When the next step may come, by the clock of `performance`. */
  let due = 0;
  try {
    for (;;) {
      await changed.promise;
      // At least a turn, which lets the pieces that are already here arrive.
      await wait(Math.max(0, due - performance.now()), over.signal).catch(() => undefined);
      if (over.signal.aborted) return { end: await ending, shown };
      changed = Promise.withResolvers();
      if (text === shown) continue;
      yield (shown = text);
      due = performance.now() + stepMs;
    }
  } finally {
    left.abort();
  }
}
