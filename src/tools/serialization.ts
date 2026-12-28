import type { BridgeToolResultSuccess } from "../models/bridge.types.js";
import type { JsonValue } from "../models/json-value.types.js";
import { isJsonObject } from "../result-schema.js";
import { isObject } from "../wire.js";

/** An object written with braces, of this realm or of another one, such as the one of a test runner. */
export function isPlain(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** For `JSON.stringify()`: refuses what it would change in silence. Only `undefined` and half an emoji are still changed. */
function exact(this: Readonly<Record<string, unknown>>, key: string, written: unknown): unknown {
  // `written` is what `toJSON()` gave: the one of a Node Buffer writes each byte as a number.
  const why = refusal(this[key], written);
  // The name and never the value: the model and the log both read this.
  if (why !== null) throw new TypeError(`${JSON.stringify(key)} ${why}`);
  return typeof written === "string" ? written.toWellFormed() : written;
}

function refusal(value: unknown, written: unknown): string | null {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Blob) {
    return "is binary data: put it in a Library and return its ID";
  }
  if (typeof written === "number" && !Number.isFinite(written)) return "is not a finite number";
  if (Number.isInteger(written) && !Number.isSafeInteger(written)) {
    return "is too big an integer to be sent exactly: return it as text";
  }
  // A Map, a Set, an Error or a Promise shows no field of its own, and would be sent as {}.
  const hidden = isObject(written) && !Array.isArray(written) && !isPlain(written) && Object.keys(written).length === 0;
  if (hidden || typeof written === "function" || typeof written === "symbol") {
    return "cannot be sent as JSON: return text, a number or a plain object";
  }
  return null;
}

/** What the model reads of a returned value: text, or an object. Any other value travels as `{ result }`. */
export function toolSuccessOutput(returned: unknown): BridgeToolResultSuccess["output"] {
  if (typeof returned === "string") return returned.toWellFormed();
  const { result } = JSON.parse(JSON.stringify({ result: returned ?? null }, exact)) as { result: JsonValue };
  return isJsonObject(result) ? result : { result };
}
