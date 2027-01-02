import { bridgeToolRunErrorSchema } from "../models/bridge.zod.js";
import { isObject } from "../wire.js";

/** The bound of the platform, in characters. */
const LONGEST = Number(bridgeToolRunErrorSchema.shape.message.meta()?.maxLength);

/** The name and the message, on as many lines as the message has. */
function describe(error: unknown): string {
  if (typeof error === "string") return error;
  try {
    // Not `instanceof`: an error made in another realm, such as the one of a test runner, is not one of ours.
    if (isObject(error) && "message" in error) return Error.prototype.toString.call(error);
  } catch {
    // Its name or its message is no text, or throws when it is read. The model still needs an answer.
    return "The function threw an error that cannot be read.";
  }
  return "The function threw something that is not an Error.";
}

/** What the model reads of a failure: the name and the message. Never the cause nor the stack, which can hold secrets. */
export function formatToolError(error: unknown): string {
  // Cut by characters: half of an emoji would make the platform refuse the whole answer. Each takes two units at most, and
  // the rest of a long text, such as a whole page, is not read.
  const start = describe(error).slice(0, 2 * LONGEST + 2);
  const characters = Array.from(start.toWellFormed());
  return characters.length > LONGEST ? `${characters.slice(0, LONGEST - 1).join("")}…` : characters.join("");
}

/** One line for the log, without its last full stop. */
export function errorInLine(error: unknown): string {
  return inLine(describe(error));
}
/**
 * One line, without its last full stop. `\s+` reads a run of spaces once. `\s*\n\s*` would read it again from each of its
 * spaces, and a long run then holds the process.
 */
export function inLine(text: string): string {
  return text.trim().replaceAll(/\s+/g, " ").replace(/\.$/, "");
}

/** Whether it is a `TryAnotherHost`. By its name, which holds when two copies of this package are in one process. */
export function asksAnotherHost(error: unknown): boolean {
  try {
    return isObject(error) && "name" in error && error.name === "TryAnotherHost";
  } catch {
    // Its name throws when it is read. The model still needs an answer.
    return false;
  }
}
