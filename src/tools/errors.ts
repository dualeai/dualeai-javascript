import { bridgeBridgeToolResultErrorSchema } from "../models/bridge.zod.js";
import { isObject } from "../wire.js";

/** The bound of the platform, in characters. */
const LONGEST = Number(bridgeBridgeToolResultErrorSchema.shape.message.meta()?.maxLength);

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
  // Cut by characters: half of an emoji would make the platform refuse the whole answer.
  const characters = Array.from(describe(error).toWellFormed());
  return characters.length > LONGEST ? `${characters.slice(0, LONGEST - 1).join("")}…` : characters.join("");
}
