import type { ToolHostResult, ToolRunSuccess } from "../models/bridge.types.js";
import {
  bridgeToolHostMessageBytesSchema,
  bridgeToolRunOutputCharactersSchema,
  bridgeToolRunOutputLevelsSchema,
} from "../models/bridge.zod.js";
import type { JsonValue } from "../models/json-value.types.js";
import { isJsonObject } from "../result-schema.js";
import { isObject } from "../wire.js";

/** An object written with braces, of this realm or of another one, such as the one of a test runner. */
export function isPlain(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** The objects and lists that a result holds inside one another: Duale AI reads no more. */
const DEEPEST_RESULT = Number(bridgeToolRunOutputLevelsSchema.maxValue);

/**
 * A value as plain objects and lists, which `JSON.stringify()` then writes as they are. Reads each part once, and refuses
 * most of what JSON would change in silence. Still changed: `undefined`, half an emoji, a date, which becomes text, and an
 * object that hides a part of itself. `holders`: the objects and lists around the value, from the outside.
 * TODO: an error with a field of its own, such as the `code` of a system error, goes out without its message.
 */
function plainCopy(value: unknown, name: string, holders: readonly object[]): unknown {
  const toJSON = (value as { readonly toJSON?: unknown } | null | undefined)?.toJSON;
  const written: unknown = typeof toJSON === "function" ? Reflect.apply(toJSON, value, [name]) : value;
  const why = refusal(value, written);
  // The name and never the value: the model and the log both read this.
  if (why !== null) throw new TypeError(`${JSON.stringify(name)} ${why}`);
  if (typeof written === "string" || written instanceof String) return written.toWellFormed();
  if (!isObject(written)) return written;
  if (holders.length >= DEEPEST_RESULT) {
    throw new TypeError(
      `The result holds more than ${DEEPEST_RESULT} objects and lists inside one another: ask for a smaller part, or return it as text`,
    );
  }
  // A loop: this throws, in the words of JSON.
  if (holders.includes(written)) JSON.stringify(written);
  const inside = [...holders, written];
  if (Array.isArray(written)) return Array.from(written, (part, index) => plainCopy(part, String(index), inside));
  const object: Record<string, unknown> = {};
  for (const [key, part] of Object.entries(written)) {
    // Half an emoji in one name would make Duale AI refuse the whole message.
    const whole = key.toWellFormed();
    const copy = plainCopy(part, whole, inside);
    if (copy === undefined) continue;
    // The one name that `=` does not add.
    if (whole === "__proto__") Object.defineProperty(object, whole, { value: copy, enumerable: true });
    else object[whole] = copy;
  }
  return object;
}

/** `written` is what `toJSON()` gave: the one of a Node Buffer writes each byte as a number. */
function refusal(value: unknown, written: unknown): string | null {
  // `isObject()` first: most parts are no object, and the other checks take longer.
  if (isObject(value) && (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Blob)) {
    return "is binary data: put it in a Library and return its ID";
  }
  if (typeof written === "number" && !Number.isFinite(written)) return "is not a finite number";
  if (typeof written === "bigint") return "is a bigint: return it as text";
  if (Number.isInteger(written) && !Number.isSafeInteger(written)) {
    return "is too big an integer to be sent exactly: return it as text";
  }
  // A Map, a Set, a Promise, or an Error without a field of its own, would be sent as {}.
  const hidden = isObject(written) && !Array.isArray(written) && !isPlain(written) && Object.keys(written).length === 0;
  if (hidden || typeof written === "function" || typeof written === "symbol") {
    return "cannot be sent as JSON: return text, a number or a plain object";
  }
  return null;
}

/** What the model reads of a returned value: text, or an object. Any other value travels as `{ result }`. */
export function toolSuccessOutput(returned: unknown): ToolRunSuccess["output"] {
  if (typeof returned === "string") return returned.toWellFormed();
  // A list travels inside a `{ result }`, which counts too.
  const result = plainCopy(returned ?? null, "result", Array.isArray(returned) ? [{}] : []) as JsonValue;
  return isJsonObject(result) ? result : { result };
}

/** The bounds of Duale AI: characters for a result, bytes for the message that carries it. */
const LONGEST_RESULT = Number(bridgeToolRunOutputCharactersSchema.maxValue);
export const LARGEST_MESSAGE = Number(bridgeToolHostMessageBytesSchema.maxValue);

/** The function ran, and Duale AI would refuse what it returned. The model reads the message, without a name before it. */
class TooLongError extends Error {
  override readonly name = "";
}

/** One message as it travels. Throws a `TooLongError` for a result that Duale AI would refuse. */
export function resultMessage(tool: string, message: ToolHostResult): Uint8Array<ArrayBuffer> {
  const tooLong = (size: string, most: number): TooLongError =>
    new TooLongError(
      `The function "${tool}" ran, but its result ${size}, and a Tool returns at most ${grouped(most)}.`,
    );
  const text = JSON.stringify(message);
  // Most results are too short to need the count: each character of the text counts as six at most.
  if (message.result.type === "success" && 6 * text.length > LONGEST_RESULT) {
    const length = lengthOf(message.result.output);
    if (length > LONGEST_RESULT) throw tooLong(`has ${grouped(length)} characters`, LONGEST_RESULT);
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > LARGEST_MESSAGE) throw tooLong(`takes ${grouped(bytes.byteLength)} bytes`, LARGEST_MESSAGE);
  return bytes;
}
export const grouped = (value: number): string => value.toLocaleString("en-US");

/**
 * The characters that Duale AI counts. In a text, an emoji is one. In JSON, a space follows each "," and ":", and what is
 * outside ASCII is written as `\u` and four digits.
 */
function lengthOf(output: ToolRunSuccess["output"]): number {
  if (typeof output === "string") return output.length - (output.match(/[\uD800-\uDBFF]/g)?.length ?? 0);
  const text = JSON.stringify(output);
  return text.length + 5 * (text.match(/[^ -~]/g)?.length ?? 0) + spacesOf(output);
}
function spacesOf(value: JsonValue): number {
  if (typeof value !== "object" || value === null) return 0;
  const parts = Object.values(value);
  const own = Array.isArray(value) ? parts.length - 1 : 2 * parts.length - 1;
  return Math.max(own, 0) + parts.reduce((sum: number, part) => sum + spacesOf(part), 0);
}
