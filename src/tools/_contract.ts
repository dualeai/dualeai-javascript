import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { RegisteredTool } from "../models/bridge.types.js";
import { bridgeRegisteredToolSchema } from "../models/bridge.zod.js";
import { toolSchema } from "../models/tool.zod.js";
import { checkOptions, inputJsonSchema, isJsonObject } from "../result-schema.js";
import type { JsonObject, ToolContext, ToolFunction, ToolOptions, Schema } from "../types.js";

/** One declared function. */
export interface HostedTool {
  readonly timeoutMs: number;
  /** What Duale AI and the model read of it. */
  readonly published: RegisteredTool;
  /** Checks what the model sent, then calls the function. */
  run(input: Readonly<Record<string, unknown>>, context: ToolContext): Promise<unknown>;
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

/**
 * Where a value is refused. Never the message of the library: it can quote the value. The model can write a name of the
 * path, so quotes keep it on its line of the log.
 */
function placeOf(issue: StandardSchemaV1.Issue): string {
  const path = (issue.path ?? []).map((part) => String(typeof part === "object" ? part.key : part));
  return path.length === 0 ? "the input as a whole" : JSON.stringify(path.join("."));
}

/** Checks a declaration at once. Each `TypeError` says what to correct. */
export function compileTool(options: unknown, run: unknown): HostedTool {
  checkOptions("tool()", options, ["name", "description", "inputSchema", "timeoutMs"]);
  const { name, description, inputSchema, timeoutMs }: Partial<Record<keyof ToolOptions<Schema>, unknown>> =
    options ?? {};

  const named = toolSchema.shape.name.safeParse(name);
  if (!named.success) throw new TypeError(`tool() refuses this "name". ${toolSchema.shape.name.description ?? ""}`);
  const refuse = (text: string): TypeError => new TypeError(`Tool "${named.data}": ${text}`);

  if (typeof run !== "function") throw refuse("the second argument of tool() must be the function to call");
  const longestMs = Number(bridgeRegisteredToolSchema.shape.timeout_seconds.maxValue) * 1000;
  if (typeof timeoutMs !== "number" || !(timeoutMs > 0 && timeoutMs <= longestMs)) {
    throw refuse(`"timeoutMs" must be a number of milliseconds, above 0 and at most ${longestMs}`);
  }

  const parameters = publishedParameters(inputJsonSchema(inputSchema, "inputSchema"), refuse);
  // The platform refuses a whole set of Tools for one wrong Tool, so the form of each is checked here. Only it
  // refuses a reserved name, or a schema that is too large.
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
  const call = run as ToolFunction<Schema>;
  const names = Object.keys(checked.data.tool.parameters.properties);
  return {
    timeoutMs,
    published: checked.data,
    async run(input, context) {
      // Most libraries drop an unknown name in silence: the model would never learn that it was not read.
      const unknown = Object.keys(input).filter((key) => !names.includes(key));
      if (unknown.length > 0) {
        throw new TypeError(
          `Unknown input: ${unknown.map((key) => JSON.stringify(key)).join(", ")}. This function takes: ${names.join(", ") || "nothing"}`,
        );
      }
      const result = await schema["~standard"].validate(input);
      if (result.issues !== undefined) {
        throw new TypeError(`Refused input: ${[...new Set(result.issues.map(placeOf))].join(", ")}`);
      }
      // A check can take time: the function never starts after its time limit.
      context.signal.throwIfAborted();
      return call(result.value, context);
    },
  };
}
