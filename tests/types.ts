// Read by the compiler alone: nothing here runs. Each function is what a developer writes, and `exactly` names the type
// that the editor must show.
import { toStandardJsonSchema } from "@valibot/to-json-schema";
import { type } from "arktype";
import { createSdk, fromPath, TaskStoppedError } from "dualeai";
import type {
  AgentResponse,
  CallOptions,
  DualeAISDK,
  InferResult,
  JsonSchema,
  JsonValue,
  Schema,
  ResultWord,
  RoutingPolicy,
  TaskLLMCost,
  TaskOptions,
  TaskOutcome,
  ToolContext,
} from "dualeai";
import * as v from "valibot";
import { z } from "zod";
import * as mini from "zod/mini";
import { z as z3 } from "zod/v3";

/** Never true for `any`, which every type accepts. */
type Same<A, B> = 0 extends 1 & A ? false : [A] extends [B] ? ([B] extends [A] ? true : false) : false;
declare function exactly<Expected>(): <Actual>(
  value: Actual,
  ...wrong: Same<Actual, Expected> extends true ? [] : [actual: Actual, expected: Expected]
) => void;
declare const sdk: DualeAISDK;
declare const taskId: string;
declare const signal: AbortSignal | undefined;
declare const condition: boolean;

const Decision = z.object({ supplier: z.string(), reason: z.string() });
interface Decided {
  supplier: string;
  reason: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the type that the check must refuse.
export function theCheckItself(text: string, anything: any): void {
  // @ts-expect-error -- a string is no number
  exactly<number>()(text);
  // @ts-expect-error -- `any` is not a type that anybody asked for
  exactly<string>()(anything);
  // @ts-expect-error -- a part of the type is not the type
  exactly<string | null>()(text);
}

// ---- The type of a result comes from the option `result`
export async function text(): Promise<void> {
  const task = await sdk.ask("List five questions.");
  exactly<string>()(await task.result());
  const page = await sdk.ask("Write a page.", { result: "markdown", streaming: true });
  exactly<string>()(await page.result());
  for await (const now of page.streamText()) exactly<string>()(now);
}
export async function schemas(): Promise<void> {
  const object = await sdk.ask("x", { result: Decision });
  const { supplier, reason } = await object.result();
  exactly<string>()(supplier);
  exactly<string>()(reason);
  const list = await sdk.ask("x", { result: z.array(Decision) });
  exactly<Decided[]>()(await list.result());
  const single = await sdk.ask("x", { result: z.enum(["yes", "no"]) });
  exactly<"yes" | "no">()(await single.result());
  const changed = await sdk.ask("x", { result: z.object({ day: z.string().transform((day) => new Date(day)) }) });
  exactly<{ day: Date }>()(await changed.result());
  const ark = await sdk.ask("x", { result: type({ sku: "string", "units?": "number" }) });
  exactly<{ sku: string; units?: number }>()(await ark.result());
  const valibot = await sdk.ask("x", { result: toStandardJsonSchema(v.object({ sku: v.string() })) });
  exactly<{ sku: string }>()(await valibot.result());
  const small = await sdk.ask("x", { result: z.toJSONSchema(mini.object({ sku: mini.string() })) });
  exactly<{ sku: string }>()(await small.result());
}
export async function plainJsonSchema(given: JsonSchema): Promise<void> {
  const literal = await sdk.ask("x", {
    result: { type: "object", properties: { a: { type: "string", minLength: 1 } } },
  });
  exactly<JsonValue>()(await literal.result());
  const fromVariable = { type: "array", items: { type: "string" } };
  const list = await sdk.ask("x", { result: fromVariable });
  exactly<JsonValue>()(await list.result());
  await sdk.ask("x", { result: { $ref: "#/$defs/a", $defs: { a: { type: "object" } } } });
  await sdk.ask("x", { result: { enum: ["yes", "no"] } as const });
  await sdk.ask("x", { result: { type: "array", items: { type: "string" }, minItems: 1 } });
  await sdk.ask("x", { result: given });
}

// ---- A Task opened again, and a Task that continues it
export async function openedAgain(): Promise<void> {
  const task = sdk.openTask(taskId, { result: Decision });
  exactly<AgentResponse<Decided>>()(task);
  const same = await task.next("And for a smaller order?", { priority: "fast", streaming: false });
  exactly<Decided>()(await same.result());
  const words = await task.next("Explain it.", { result: "markdown", streaming: true });
  exactly<string>()(await words.result());
  const other = await task.next("How many units?", { result: z.object({ units: z.number() }) });
  exactly<{ units: number }>()(await other.result());
  const plain = await task.next("As data.", { result: { type: "object" } });
  exactly<JsonValue>()(await plain.result());
  const { acceptedAt } = await task.stop("Wrong supplier list");
  exactly<Date>()(acceptedAt);
}
export function openedAsText(): AgentResponse {
  const task = sdk.openTask(taskId);
  exactly<AgentResponse>()(task);
  return task;
}

// ---- The status of a Task
export async function statusOfATask(): Promise<void> {
  const task = sdk.openTask(taskId, { result: Decision });
  exactly<TaskOutcome | null>()(await task.status({ signal }));
}
/** Each word is accepted, and so is any later one: `tsc` never says that a word is missing here. */
export function inWords(outcome: TaskOutcome | null): string {
  if (outcome === null) return "Nothing is recorded yet";
  const { status, errorCode, startedAt, endedAt } = outcome;
  exactly<Date | null>()(startedAt);
  exactly<Date | null>()(endedAt);
  switch (status) {
    case "running":
      return `Runs since ${startedAt?.toISOString() ?? ""}`;
    case "completed":
    case "stopped":
      return `${status} at ${endedAt?.toISOString() ?? ""}`;
    case "failed":
      return errorCode === "BILLING_LIMIT_EXCEEDED" ? "Reload the wallet" : (errorCode ?? "failed");
    case "outcome_not_recorded":
      return "How it ended is not recorded";
    default:
      exactly<string>()(status);
      return status;
  }
}
export function noOutcome(outcome: TaskOutcome): unknown[] {
  return [
    // @ts-expect-error -- it is null while nothing is recorded
    sdk.openTask(taskId).status() satisfies Promise<TaskOutcome>,
    // @ts-expect-error -- the end can be missing
    outcome.endedAt.getTime(),
    // @ts-expect-error -- a record that was read does not change
    (outcome.status = "completed"),
  ];
}

// ---- The LLM cost of a Task
export async function costOfATask(): Promise<void> {
  const cost = await sdk.openTask(taskId, { result: Decision }).llmCost({ signal });
  exactly<TaskLLMCost | null>()(cost);
  if (cost === null) return;
  for (const [currency, amount] of Object.entries(cost.byCurrency)) {
    exactly<string>()(currency);
    exactly<number>()(amount);
  }
}
export function noAmount(cost: TaskLLMCost): unknown[] {
  return [
    // @ts-expect-error -- it is null while no Task that started is recorded
    sdk.openTask(taskId).llmCost() satisfies Promise<TaskLLMCost>,
    // @ts-expect-error -- no cost can be known in this currency
    cost.byCurrency["USD"].toFixed(2),
    // @ts-expect-error -- a record that was read does not change
    (cost.byCurrency["USD"] = 0),
  ];
}

// ---- What the request can say
export async function everyOption(person: { id: string }, order: { id: string }): Promise<void> {
  await sdk.ask("x", {
    taskId: `supplier-${person.id}-${order.id}`,
    deadline: new Date(Date.now() + 10 * 60_000),
    priority: "fast",
    routing: { targetAccuracy: 0.85, speedPreference: 0.5, costSensitivity: 0.2 },
    files: [fromPath("2025.pdf", "Contract in force"), { data: new Uint8Array(3), filename: "note.txt" }],
  });
}
/** A web framework gives the file of a form as a `Buffer`, whose type does not say where its bytes are. */
export async function fileOfAForm(file: { buffer: Buffer; originalname: string }): Promise<void> {
  await sdk.ask("x", { files: [{ data: file.buffer, filename: file.originalname }] });
}
/** Passing on a value that may be missing is ordinary code. */
export async function missingValues(maybe: {
  id: string | undefined;
  routing: RoutingPolicy | undefined;
  word: ResultWord | undefined;
}): Promise<void> {
  await sdk.ask("x", { signal, taskId: maybe.id, routing: maybe.routing });
  await sdk.ask("x", { result: maybe.word });
  await sdk.openTask(taskId).result({ signal });
  const base: TaskOptions = { priority: "fast" };
  const task = await sdk.ask("x", { ...base, result: Decision, streaming: false });
  exactly<Decided>()(await task.result());
}
/** One check that several Tools share. */
export async function sharedCheck(): Promise<void> {
  const onlyStaff =
    <Input>(run: (input: Input, context: ToolContext) => Promise<string>) =>
    (input: Input, context: ToolContext) =>
      context.startedBy.id === "service_account:intranet" ? run(input, context) : "Refused: ask from the intranet.";
  const options = { description: "x", timeoutMs: 30_000 };
  const read = sdk.tool(
    { ...options, name: "read_order", inputSchema: z.object({ orderId: z.string() }) },
    onlyStaff(async ({ orderId }) => Promise.resolve(orderId)),
  );
  sdk.tool(
    { ...options, name: "refund", inputSchema: z.object({ units: z.number() }) },
    onlyStaff(async ({ units }) => Promise.resolve(units.toFixed())),
  );
  const context: ToolContext = {
    signal: new AbortController().signal,
    remainingMs: () => 30_000,
    taskId,
    toolCallId: "0f",
    startedBy: { id: "service_account:intranet" },
    correctedBy: [],
  };
  exactly<string>()(await read({ orderId: "1042" }, context));
}
/** A function of the developer that takes any schema. */
export async function wrapped<S extends Schema>(schema: S, options: CallOptions): Promise<InferResult<S>> {
  const task = await sdk.ask("x", { result: schema, ...options });
  return task.result();
}
export async function closes(): Promise<void> {
  await using own = createSdk({ token: "dualeai_0", endpoint: "https://platform.test" });
  await own.ask("x");
}
export function whyItStopped(error: unknown): string {
  return error instanceof TaskStoppedError && error.cause === "wallet_empty" ? "Reload the wallet" : "";
}
export function inAPage(): Promise<Response> {
  return sdk.openTask(taskId).toResponse();
}

// ---- What the compiler refuses
export function refused(form: FormData): unknown[] {
  return [
    // @ts-expect-error -- a schema of Valibot does not describe itself without its converter
    sdk.ask("x", { result: v.object({ a: v.string() }) }),
    // @ts-expect-error -- Zod 3 does not describe itself
    sdk.ask("x", { result: z3.object({ a: z3.string() }) }),
    // @ts-expect-error -- Zod Mini does not describe itself without z.toJSONSchema()
    sdk.ask("x", { result: mini.object({ a: mini.string() }) }),
    // @ts-expect-error -- the fields of a schema are not a schema
    sdk.ask("x", { result: Decision.shape }),
    // @ts-expect-error -- a shorthand is not a JSON Schema
    sdk.ask("x", { result: { supplier: "string" } }),
    // @ts-expect-error -- a JSON Schema says what its root accepts
    sdk.ask("x", { result: {} }),
    // @ts-expect-error -- no such word
    sdk.ask("x", { result: "md" }),
    // @ts-expect-error -- a misspelled option
    sdk.ask("x", { result: Decision, prioritty: "fast" }),
    // @ts-expect-error -- the word is `result`
    sdk.ask("x", { schema: Decision }),
    // @ts-expect-error -- only text is sent while it is written
    sdk.ask("x", { result: Decision, streaming: true }),
    // @ts-expect-error -- an object without `result` in one case would have a wrong type
    sdk.ask("x", condition ? { result: Decision } : {}),
    // @ts-expect-error -- a deadline is a moment, not a length
    sdk.ask("x", { deadline: 600_000 }),
    // @ts-expect-error -- only fromPath() names a file of this computer
    sdk.ask("x", { files: [{ path: "2025.pdf" }] }),
    // @ts-expect-error -- a form also holds texts: keep those that are a File
    sdk.ask("x", { files: form.getAll("files") }),
    // @ts-expect-error -- opening a Task sends nothing, so nothing can be ended
    sdk.openTask(taskId, { signal }),
    // @ts-expect-error -- a handle is not a promise: its result is
    sdk.openTask(taskId) satisfies PromiseLike<unknown>,
    // @ts-expect-error -- the option is `agentId`
    createSdk({ agent: "invoice-review" }),
  ];
}
