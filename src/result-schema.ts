// What a developer gives: the form of a result or of a Tool's input, as JSON Schema, and the check of the options.
import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";
import { ResultValidationError } from "./exceptions.js";
import type { BridgeTaskResult } from "./models/bridge.types.js";
import type { JsonValue } from "./models/json-value.types.js";
import type { ResponseFormat } from "./models/response-format.types.js";
import { responseFormatPredefinedResponseFormatSchema } from "./models/response-format.zod.js";
import type { CallOptions, ResultWord } from "./types.js";

/** What one request asked for, and how its result is read. */
export interface ResultReader<T> {
  /** What the request carries. Undefined when the developer asked for nothing. */
  readonly responseFormat: ResponseFormat | undefined;
  readonly isText: boolean;
  read(result: BridgeTaskResult, taskId: string): Promise<T>;
}

type JsonObject = Record<string, JsonValue>;
type Validate = StandardSchemaV1.Props["validate"];

/** Reads the option `result`. A `TypeError` says what to correct, before any request. */
export function resultReader(result: unknown): ResultReader<unknown> {
  if (result === undefined) return textReader(undefined);
  if (typeof result === "string") {
    const word = responseFormatPredefinedResponseFormatSchema.safeParse(result);
    if (word.success) return textReader(word.data);
    const words = responseFormatPredefinedResponseFormatSchema.options.join(", ");
    throw new TypeError(`"result" has no word "${result}". It takes ${words}.`);
  }
  const standard = standardProps(result);
  if (standard !== undefined) return dataReader(inputJsonSchema(result, "result"), standard.validate);
  if (isJsonSchema(result)) return dataReader(jsonCopy(result), null);
  throw new TypeError(
    '"result" takes a schema, such as z.object({ … }), a JSON Schema with a "type" at its root, or a word such as "markdown".',
  );
}

function textReader(word: ResultWord | undefined): ResultReader<string> {
  return {
    responseFormat: word,
    isText: true,
    // A Task opened without the schema of its request can hold data: its JSON is the text of it.
    read: ({ completion, validated_data }) => Promise.resolve(completion ?? JSON.stringify(validated_data)),
  };
}

/** `validate` is null for a plain JSON Schema, which Duale AI alone checks. */
function dataReader(schema: JsonObject, validate: Validate | null): ResultReader<unknown> {
  // Duale AI gives an object: any other result travels as `{ value }`.
  const wrapped = schema["type"] !== "object";
  return {
    responseFormat: { json_schema: wrapped ? wrap(schema) : schema },
    isText: false,
    async read({ completion, validated_data }, taskId) {
      const held: unknown = validated_data ?? completion;
      const result = wrapped && isJsonObject(held) && "value" in held ? held["value"] : held;
      if (validate === null) return result;
      const answer = await validate(result);
      if (answer.issues === undefined) return answer.value;
      throw mismatch(taskId, answer.issues, result);
    },
  };
}

/** Puts a schema in the field `value` of an object. `$defs` stays at the root: what any other reference names moves. */
function wrap({ $schema, $id, $defs, ...value }: JsonObject): JsonObject {
  const properties = { value };
  const whole = { $schema, $id, type: "object", properties, required: ["value"], additionalProperties: false, $defs };
  return jsonCopy(whole, (key, item) =>
    key === "$ref" && typeof item === "string" ? item.replace(/^#(?=$|\/(?!\$defs\/))/, "#/properties/value") : item,
  );
}

/** As it travels, where a field without a value disappears. No later change of the developer's object reaches it. */
function jsonCopy(schema: unknown, reviver?: (key: string, value: unknown) => unknown): JsonObject {
  return JSON.parse(JSON.stringify(schema), reviver) as JsonObject;
}

function mismatch(taskId: string, issues: readonly StandardSchemaV1.Issue[], result: unknown): ResultValidationError {
  return new ResultValidationError(
    "The result does not match the schema of the request. `issues` says where, and `result` keeps it.",
    taskId,
    issues.map(({ message, path = [] }) => ({
      message,
      path: path.map((part) => {
        const key = typeof part === "object" ? part.key : part;
        return typeof key === "symbol" ? String(key) : key;
      }),
    })),
    result,
  );
}

const LIBRARIES: Readonly<Record<string, string>> = {
  zod: "Take Zod 4.2 or later. With Zod Mini, give z.toJSONSchema(schema).",
  arktype: "Take ArkType 2.1.28 or later.",
  valibot: "Give toStandardJsonSchema(schema), from @valibot/to-json-schema.",
};
/** What a schema of a library accepts, as JSON Schema. The `TypeError` names `option` and says what to correct. */
export function inputJsonSchema(schema: unknown, option: string): JsonObject {
  const standard = standardProps(schema);
  if (standard === undefined) throw new TypeError(`"${option}" takes a schema, such as z.object({ … }).`);
  if (typeof standard.jsonSchema?.input !== "function") {
    const advice = LIBRARIES[standard.vendor] ?? "Take a library that follows Standard JSON Schema.";
    throw new TypeError(`"${option}" is a schema that does not describe itself as JSON Schema. ${advice}`);
  }
  const written = describe(schema, standard.jsonSchema, standard.vendor, option);
  // Zod gives the limits of a double to some numbers: Duale AI refuses an integer that a double does not hold exactly.
  // TODO: Zod gives an integer the limits of a safe one, so the same function declared in Python is another Tool for Duale
  // AI. Leave them out for a Tool.
  return rootOf(
    jsonCopy(written, (key, value) =>
      BOUNDS.includes(key) && Number.isInteger(value) && !Number.isSafeInteger(value) ? undefined : value,
    ),
  );
}
const BOUNDS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"];

function describe(schema: unknown, converter: StandardJSONSchemaV1.Converter, vendor: string, option: string): unknown {
  // What JSON does not have, in the words of ArkType. Its version 3 would write each of them as "anything".
  const libraryOptions = { fallback: { date: refuse, domain: refuse, proto: refuse } };
  try {
    return converter.input({ target: "draft-2020-12", ...(vendor === "arktype" && { libraryOptions }) });
  } catch (error) {
    // `z.toJSONSchema()` gives a schema that is written already. Before Zod 4.3, that of Zod Mini cannot write itself.
    if (isJsonObject(schema) && "$schema" in schema) return schema;
    throw new TypeError(
      `"${option}" has a part that JSON Schema cannot say: ${error instanceof Error ? error.message : String(error)}. ` +
        "JSON has no date, big integer or class: ask for text, such as an ISO date.",
      { cause: error },
    );
  }
}
function refuse({ code }: { code: string }): never {
  throw new TypeError(`JSON has no such type (${code})`);
}

/** A library can write a named or a recursive object as a reference to its definition. */
function rootOf(schema: JsonObject): JsonObject {
  const { $ref, ...beside } = schema;
  if (typeof $ref !== "string" || !$ref.startsWith("#/$defs/") || !isJsonObject(schema["$defs"])) return schema;
  const definition = schema["$defs"][$ref.slice("#/$defs/".length)];
  return isJsonObject(definition) ? { ...beside, ...definition } : schema;
}

function standardProps(
  schema: unknown,
): (StandardSchemaV1.Props & { readonly jsonSchema?: StandardJSONSchemaV1.Converter }) | undefined {
  // A schema of ArkType is a function.
  if (schema === null || (typeof schema !== "object" && typeof schema !== "function")) return undefined;
  if (!("~standard" in schema)) return undefined;
  return schema["~standard"] as StandardSchemaV1.Props;
}

const TYPES = ["object", "array", "string", "number", "integer", "boolean", "null"];
/** A JSON Schema whose root says what it accepts. `{ supplier: "string" }` says nothing, and would accept anything. */
function isJsonSchema(value: unknown): value is JsonObject {
  if (!isJsonObject(value)) return false;
  if ("type" in value) return [value["type"]].flat().every((type) => TYPES.includes(type as string));
  return ["$ref", "const", "enum", "anyOf", "oneOf", "allOf"].some((word) => word in value);
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Refuses an option that does not exist, and says those that do. `call` is what the developer wrote, such as `ask()`. */
export function checkOptions(
  call: string,
  options: unknown,
  names: readonly string[],
): asserts options is object | undefined {
  if (options === undefined) return;
  // An `AbortSignal` given in place of `{ signal }` has no key to refuse.
  if (Object.prototype.toString.call(options) !== "[object Object]") {
    throw new TypeError(`${call} takes its options in an object: { ${names.join(", ")} }.`);
  }
  for (const [name, value] of Object.entries(options as object)) {
    if (value === undefined || names.includes(name)) continue;
    throw new TypeError(`${call} has no option "${name}". It takes ${names.join(", ")}.`);
  }
}

export function signalOf(call: string, options: CallOptions | undefined): AbortSignal | undefined {
  checkOptions(call, options, ["signal"]);
  return options?.signal;
}
