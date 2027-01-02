// Reads what Duale AI sends. Most generated schemas refuse all that they do not name, which is right for what the SDK
// sends. For an answer, an installed version must keep working when Duale AI adds a field or a word, so what is new is
// told apart from what is wrong here.
import type { core, ZodType } from "zod";
import { DualeAIConnectionError } from "./exceptions.js";

type Issue = core.$ZodIssue;

/**
 * An answer, checked. It can hold a field or a word that this version does not know, so a reader takes from it only the
 * fields that it names.
 */
export function readWire<T>(schema: ZodType<T>, value: unknown, what: string): T {
  const wrong = schema.safeParse(value).error?.issues.find((issue) => !isNew(issue, value));
  if (wrong !== undefined) throw unreadable(place(what, wrong.path));
  // Not what the schema gives, which rebuilds an object without its prototype: a developer who compares or passes on the
  // tags of a Library would notice.
  return value as T;
}

/**
 * `readWire()`, except what the object at `path` holds, if there is one: any JSON, which a customer or a model wrote. It
 * came out of `JSON.parse`, and to check each value of a large one takes far longer than to parse it.
 */
export function readWireAround<T>(schema: ZodType<T>, value: unknown, what: string, path: readonly string[]): T {
  readWire(schema, emptied(value, path), what);
  return value as T;
}

/** The same value, with an empty object in place of the one at `path`. */
function emptied(value: unknown, [key, ...inner]: readonly string[]): unknown {
  if (!isObject(value) || Array.isArray(value)) return value;
  if (key === undefined) return {};
  return Object.hasOwn(value, key) ? { ...value, [key]: emptied(Reflect.get(value, key), inner) } : value;
}

/** The error for an answer that no retry repairs. `where` names the place, never the value. */
export function unreadable(where: string): DualeAIConnectionError {
  return new DualeAIConnectionError(
    `Duale AI sent an answer that this version of the SDK cannot read: ${where}. Update the package "dualeai".`,
    {},
  );
}

/** Whether the schema refuses this part of `value` only because it is new, or because JavaScript rounds it. */
function isNew(issue: Issue, value: unknown): boolean {
  if (issue.code === "unrecognized_keys") return true;
  const found = issue.path.reduce<unknown>(
    (inner, key) => (isObject(inner) ? Reflect.get(inner, key) : undefined),
    value,
  );
  // The schemas refuse a whole number that JavaScript rounds. A tag can hold one.
  if (Number.isInteger(found) && !Number.isSafeInteger(found)) return true;
  // A list of one word is the mark of a form, such as the `type` of an event.
  if (typeof found === "string" && closedList(issue).length > 1) return true;
  return issue.code === "invalid_union" && issue.errors.some((form) => form.every((inner) => isNew(inner, found)));
}

/** The words that the schema accepts at this place. It writes a list as one check, or as a union of single words. */
export function closedList(issue: Issue): readonly unknown[] {
  if (issue.code === "invalid_value") return issue.values;
  if (issue.code !== "invalid_union") return [];
  const words = issue.errors.map(([only, ...others]) =>
    only?.code === "invalid_value" && others.length === 0 ? only.values : [],
  );
  return words.every((word) => word.length > 0) ? words.flat() : [];
}

export function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** Bytes as Duale AI writes them in a text. */
export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function place(what: string, path: readonly PropertyKey[]): string {
  return what + path.map((key) => (typeof key === "number" ? `[${key}]` : `.${String(key)}`)).join("");
}
