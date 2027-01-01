// A Task while it runs: the test decides when each of its events leaves.
import type { Answer } from "./platform.ts";

export interface TaskEvent {
  readonly type: string;
  readonly [field: string]: unknown;
}
export const timestamp = "2026-12-27T09:30:00Z";
export function completed(completion: string | null, validated_data: object | null): TaskEvent {
  return { type: "task.completed", timestamp, result: { completion, validated_data } };
}
/** An event as Duale AI writes it. */
export function block(event: TaskEvent, index: number): string {
  return `id: ${index + 1}:1\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export class LiveTask {
  readonly #blocks: string[] = [];
  #isOver = false;
  readonly #left = Promise.withResolvers<undefined>();
  #more = Promise.withResolvers<undefined>();
  /** Settles when a connection of the SDK closes. */
  readonly left = this.#left.promise;

  /** For each connection: every event so far, then the next ones. It ends behind the one that ends the Task. */
  get answer(): Answer {
    let next = 0;
    const events: AsyncIterator<string> = {
      next: async () => {
        while (this.#blocks.length === next) {
          if (this.#isOver) return { done: true, value: undefined };
          await this.#more.promise;
        }
        next += 1;
        return { done: false, value: this.#blocks[next - 1] ?? "" };
      },
      return: () => {
        this.#left.resolve(undefined);
        return Promise.resolve({ done: true, value: undefined });
      },
    };
    return { events: { [Symbol.asyncIterator]: () => events } };
  }
  send(event: TaskEvent): this {
    this.#blocks.push(block(event, this.#blocks.length));
    this.#isOver = /^task\.(completed|error|stopped)$/.test(event.type);
    this.#more.resolve(undefined);
    this.#more = Promise.withResolvers();
    return this;
  }
  /** The next piece of the text. */
  write(delta: string): this {
    return this.send({ type: "content.delta", delta, generation: 1, sequence: this.#blocks.length });
  }
  /** Cuts the connections. */
  lose(): void {
    this.#more.reject(new Error("the network is gone"));
  }
}
