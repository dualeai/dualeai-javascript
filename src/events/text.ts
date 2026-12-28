import type { Context } from "../context.js";
import { eitherSignal, followTask } from "./client.js";
import type { TaskEnd } from "./client.js";

/** The end of a Task, and the last text that came before it. */
interface LastStep {
  readonly end: TaskEnd;
  readonly shown: string;
}

/** The whole text so far, each time it changes: the pieces that are already here make one step. */
export async function* textSteps(
  context: Context,
  taskId: string,
  given: AbortSignal | undefined,
): AsyncGenerator<string, LastStep, undefined> {
  const left = new AbortController();
  let generation = 0;
  /** By position, since they can cross. */
  let pieces: string[] = [];
  let text = "";
  let changed = Promise.withResolvers<undefined>();
  const ending = followTask(context, { taskId, signal: eitherSignal(left.signal, given) }, (event) => {
    if (event.type === "tool.use" || event.generation < generation) return;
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
  // Lets the pieces that are already here arrive.
  const soon = () => new Promise<undefined>((resolve) => setTimeout(resolve, 0, undefined));
  let shown = "";
  try {
    for (;;) {
      const end = await Promise.race([ending, changed.promise.then(soon)]);
      if (end !== undefined) return { end, shown };
      changed = Promise.withResolvers();
      if (text !== shown) yield (shown = text);
    }
  } finally {
    left.abort();
  }
}
