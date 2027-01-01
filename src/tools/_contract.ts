import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { RegisteredTool } from "../models/bridge.types.js";
import { bridgeRegisteredToolSchema } from "../models/bridge.zod.js";
import { toolSchema } from "../models/tool.zod.js";
import { checkOptions, inputJsonSchema, isJsonObject } from "../result-schema.js";
import type { JsonObject, ToolFunction, ToolOptions, Schema } from "../types.js";

/** One declared function. */
export interface HostedTool {
  readonly timeoutMs: number;
  /** What Duale AI gets of it. */
  readonly published: RegisteredTool;
  /** What the function gets of what the model sent. Throws a `RefusedInput`. */
  check(input: Readonly<Record<string, unknown>>): Promise<unknown>;
  /** `input` is what `check()` gave. */
  readonly run: ToolFunction<Schema>;
}

/** What the model can send: one object, with each input named. A rule about the whole object is only checked on a call. */
function publishedParameters(schema: JsonObject, refuse: (text: string) => TypeError): JsonObject {
  const { type, properties = {}, required = [], additionalProperties = false, $defs } = schema;
  if (type !== "object" || !isJsonObject(properties) || additionalProperties !== false) {
    throw refuse('"inputSchema" must be one object that names every input, such as z.object({ sku: z.string() })');
  }
  // The platform accepts such a name, then never offers the Tool to a model.
  const reserved = Object.keys(properties).find((name) => name.startsWith("__"));
  if (reserved !== undefined) throw refuse(`the input "${reserved}" needs another name: "__" is reserved at the start`);
  return { type, properties, required, additionalProperties, ...($defs !== undefined && { $defs }) };
}

/** The model reads the whole message, which can quote what it sent. The log takes `inputs` alone. */
export class RefusedInput extends TypeError {
  override readonly name = "RefusedInput";
  /** In quotes, which keep a name that the model wrote on its line of the log. */
  readonly inputs: string;

  constructor(message: string, inputs: readonly string[]) {
    super(message);
    this.inputs = [...new Set(inputs)].map((name) => JSON.stringify(name)).join(", ");
  }
}

/** Says every fault in the words of the schema: those that the developer gave to a check tell the model what to write. */
function refusal(issues: readonly StandardSchemaV1.Issue[]): RefusedInput {
  const paths = issues.map(({ path = [] }) => path.map((part) => String(typeof part === "object" ? part.key : part)));
  const faults = issues.map(({ message }, index) => {
    const place = paths[index]?.join(".") ?? "";
    // Without a place, it is a rule about the whole input.
    return place === "" ? message : `${JSON.stringify(place)}: ${message}`;
  });
  // Never a deeper name for the log: a key can be the customer's data.
  const inputs = paths.flatMap(([input]) => input ?? []);
  return new RefusedInput(faults.join("; "), inputs);
}

/** Checks a declaration at once. Each `TypeError` says what to correct. */
export function compileTool(options: unknown, run: unknown): HostedTool {
  checkOptions("tool()", options, ["name", "description", "inputSchema", "timeoutMs"]);
  const { name, description, inputSchema, timeoutMs }: Partial<Record<keyof ToolOptions<Schema>, unknown>> =
    options ?? {};

  const named = toolSchema.shape.name.safeParse(name);
  if (!named.success) throw new TypeError(`tool() refuses this "name". ${toolSchema.shape.name.description ?? ""}`);
  const refuse = (text: string): TypeError => new TypeError(`Tool "${named.data}": ${text}`);

  if (typeof description === "string" && description.trim() === "") throw refuse('"description" is empty');
  if (typeof run !== "function") throw refuse("the second argument of tool() must be the function to call");
  const longestMs = Number(bridgeRegisteredToolSchema.shape.timeout_seconds.maxValue) * 1000;
  if (timeoutMs === undefined) throw refuse('"timeoutMs" is required, such as 30_000 for 30 seconds.');
  if (typeof timeoutMs !== "number" || !(timeoutMs > 0 && timeoutMs <= longestMs)) {
    throw refuse(`"timeoutMs" must be a number of milliseconds, above 0 and at most ${longestMs}`);
  }

  const parameters = publishedParameters(inputJsonSchema(inputSchema, "inputSchema"), refuse);
  // The platform refuses a whole set of Tools for one wrong Tool, so the form of each is checked here. Only it refuses a
  // schema that is too large.
  const checked = bridgeRegisteredToolSchema.safeParse({
    tool: { name, description, parameters },
    timeout_seconds: timeoutMs / 1000,
  });
  if (!checked.success) {
    const [first] = checked.error.issues;
    const [, field, ...inside] = first?.path ?? [];
    const place = field === "parameters" ? `"${["inputSchema", ...inside.map(String)].join(".")}"` : '"description"';
    throw refuse(`${place} is refused: ${first?.message ?? ""}`);
  }

  // Both were checked above: the schema by `inputJsonSchema`, the function by its type.
  const schema = inputSchema as Schema;
  const names = Object.keys(checked.data.tool.parameters.properties);
  return {
    timeoutMs,
    published: checked.data,
    async check(input) {
      // Most libraries drop an unknown name in silence: the model would never learn that it was not read.
      const unknown = Object.keys(input).filter((key) => !names.includes(key));
      if (unknown.length > 0) {
        const written = unknown.map((key) => JSON.stringify(key)).join(", ");
        throw new RefusedInput(`${written} is unknown. This function takes: ${names.join(", ") || "nothing"}`, unknown);
      }
      const result = await schema["~standard"].validate(input);
      if (result.issues !== undefined) throw refusal(result.issues);
      return result.value;
    },
    run: run as ToolFunction<Schema>,
  };
}
