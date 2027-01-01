import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { toStandardJsonSchema } from "@valibot/to-json-schema";
import { type } from "arktype";
import { type DualeAISDK, ResultValidationError } from "dualeai";
import * as v from "valibot";
import { z } from "zod";
import * as mini from "zod/mini";
import { z as z3 } from "zod/v3";
import { block, completed } from "./support/live-task.ts";
import { type Platform, startPlatform, TASKS } from "./support/platform.ts";
import { quickSdk } from "./support/shared.ts";

const TASK = "order-1042";
type Json = Record<string, unknown>;

let platform: Platform;
let sdk: DualeAISDK;
beforeEach(async () => {
  platform = await startPlatform();
  platform.on("http-bridge", "POST", TASKS, () => ({ status: 202 }));
  sdk = quickSdk(platform, {});
});
afterEach(async () => {
  await sdk.close();
  await platform.stop();
});

/** Any value as the option, also one that TypeScript refuses. */
const asking = (result: unknown) => ({ result }) as { result: "text" };
/** What the request says of the form of its result. */
async function formatOf(result: unknown): Promise<unknown> {
  await sdk.ask("Work.", asking(result));
  return (platform.received.at(-1)?.body as Json)["response_format"];
}
/** The JSON Schema that the request carries. */
async function sent(result: unknown): Promise<Json> {
  const format = await formatOf(result);
  assert.ok(typeof format === "object" && format !== null, "the request carries a JSON Schema");
  return (format as { json_schema: Json }).json_schema;
}
/** What the developer gets when Duale AI holds this data, or this text, for the Task. */
function read(result: unknown, data: Json | null, text: string | null = null): Promise<unknown> {
  platform.on("http-bridge", "GET", `${TASKS}/${TASK}`, () => ({ events: [block(completed(text, data), 0)] }));
  return sdk.openTask(TASK, asking(result)).result();
}
/** What a local reference names (RFC 6901). */
function follow(schema: Json, reference: string): unknown {
  let place: unknown = schema;
  for (const key of reference.split("/").slice(1)) place = (place as Json)[key];
  return place;
}
/** Why `ask()` refuses this option, which it does before any request. */
async function refusalOf(result: unknown): Promise<string> {
  const error: unknown = await sdk.ask("Work.", asking(result)).then(
    () => assert.fail("nothing was refused"),
    (reason: unknown) => reason,
  );
  assert.ok(error instanceof TypeError, `a TypeError, not ${String(error)}`);
  assert.equal(platform.outer.length, 0);
  return error.message;
}

const objects = {
  Zod: z.object({ supplier: z.string(), units: z.number() }),
  "Zod Mini, with its converter": z.toJSONSchema(mini.object({ supplier: mini.string(), units: mini.number() })),
  ArkType: type({ supplier: "string", units: "number" }),
  "Valibot, with its converter": toStandardJsonSchema(v.object({ supplier: v.string(), units: v.number() })),
};
for (const [library, schema] of Object.entries(objects)) {
  test(`an object of ${library} travels as its JSON Schema, and the result is checked against it`, async () => {
    const { type: root, properties, required } = await sent(schema);
    assert.equal(root, "object");
    assert.deepEqual(properties, { supplier: { type: "string" }, units: { type: "number" } });
    assert.deepEqual(new Set(required as string[]), new Set(["supplier", "units"]));

    const result = { supplier: "Acme", units: 3 };
    assert.deepEqual(await read(schema, result), result);
    await assert.rejects(read(schema, { supplier: "Acme", units: "three" }), ResultValidationError);
  });
}

const values: Record<string, [schema: unknown, value: unknown]> = {
  "a list of Zod": [z.array(z.string()), ["Acme", "Globex"]],
  "a boolean of Zod": [z.boolean(), false],
  "a word of a list of Zod": [z.enum(["yes", "no"]), "no"],
  "an object or nothing of Zod": [z.object({ sku: z.string() }).nullable(), null],
  "one object among two of Zod": [z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]), { b: "y" }],
  "a list of ArkType": [type("string[]"), ["Acme"]],
  "a number of Valibot": [toStandardJsonSchema(v.number()), 0],
  "a list of a plain JSON Schema": [{ type: "array", items: { type: "string" } }, ["Acme"]],
  "a choice of a plain JSON Schema": [{ enum: ["yes", "no"] }, "yes"],
};
for (const [name, [schema, value]] of Object.entries(values)) {
  test(`${name} travels inside an object, and comes back alone`, async () => {
    const { type: root, properties, required, additionalProperties } = await sent(schema);
    assert.equal(root, "object");
    assert.deepEqual(Object.keys(properties as Json), ["value"]);
    assert.deepEqual(required, ["value"]);
    assert.equal(additionalProperties, false);
    assert.deepEqual(await read(schema, { value }), value);
  });
}

test("a named object travels as the object that it names", async () => {
  const named = z.object({ sku: z.string() }).meta({ id: "Named" });
  assert.equal((await sent(named))["type"], "object");
  assert.deepEqual(await read(named, { sku: "sku-1" }), { sku: "sku-1" });
});

test("an object whose only field is called `value` stays an object", async () => {
  assert.deepEqual(await read(z.object({ value: z.string() }), { value: "Acme" }), { value: "Acme" });
  const plain = { type: "object", properties: { value: { type: "string" } } };
  assert.deepEqual(await read(plain, { value: "Acme" }), { value: "Acme" });
});

test("the references of a wrapped schema still name what they named", async () => {
  type Tree = (string | Tree)[];
  const tree: z.ZodType<Tree> = z.lazy(() => z.array(z.union([z.string(), tree])));
  const schema = await sent(tree);
  const references = [...JSON.stringify(schema).matchAll(/"\$ref":"([^"]+)"/g)].map(([, reference]) => reference ?? "");
  assert.ok(references.length > 0, "a schema that contains itself has a reference");
  for (const reference of references) assert.equal((follow(schema, reference) as Json)["type"], "array", reference);

  const withDefinitions = {
    type: "array",
    items: { anyOf: [{ $ref: "#/$defs/sku" }, { $ref: "#/definitions/name" }] },
    $defs: { sku: { type: "string", minLength: 1 } },
    definitions: { name: { type: "string", minLength: 2 } },
  };
  const wrapped = await sent(withDefinitions);
  const { items } = (wrapped["properties"] as { value: { items: { anyOf: { $ref: string }[] } } }).value;
  assert.deepEqual(
    items.anyOf.map(({ $ref }) => follow(wrapped, $ref)),
    [withDefinitions.$defs.sku, withDefinitions.definitions.name],
  );
});

test("a field that has the name of a keyword is a field", async () => {
  const fields = await sent(z.object({ $ref: z.string(), minimum: z.string() }));
  assert.deepEqual(Object.keys(fields["properties"] as Json), ["$ref", "minimum"]);
});

test("a bound that JSON numbers do not hold exactly is left out, and the others stay", async () => {
  const { properties } = await sent(z.object({ any: z.float64(), some: z.number().min(3).max(4.5) }));
  assert.deepEqual(properties, { any: { type: "number" }, some: { type: "number", minimum: 3, maximum: 4.5 } });
});

const notInJson = {
  "a date of Zod": z.object({ due: z.date() }),
  "a date of ArkType": type({ due: "Date" }),
  "a big integer of ArkType": type({ due: "bigint" }),
  "a map of ArkType": type({ due: "Map" }),
  "a date of Valibot": toStandardJsonSchema(v.object({ due: v.date() })),
};
for (const [name, schema] of Object.entries(notInJson)) {
  test(`${name} is refused before any request`, async () => {
    assert.match(await refusalOf(schema), /^"result" .*ask for text, such as an ISO date\.$/s);
  });
}

test("a schema that cannot describe itself is refused with what to take", async () => {
  assert.match(await refusalOf(z3.object({ a: z3.string() })), /"result".*Take Zod 4\.2 or later/);
  assert.match(await refusalOf(mini.object({ a: mini.string() })), /With Zod Mini, give z\.toJSONSchema/);
  assert.match(await refusalOf(v.object({ a: v.string() })), /toStandardJsonSchema\(schema\)/);
  const tool = { name: "read_stock", description: "Units.", inputSchema: z3.object({}) as never, timeoutMs: 1_000 };
  const refused = { name: "TypeError", message: /^"inputSchema" .*Take Zod 4\.2/ };
  assert.throws(() => {
    sdk.tool(tool, () => 3);
  }, refused);
});

const notASchema: Record<string, unknown> = {
  "an empty object": {},
  "a shorthand": { supplier: "string" },
  "the fields of a Zod object": { supplier: z.string() },
  "the fields of a Zod object, one called `type`": { type: z.string() },
  "properties alone": { properties: { supplier: { type: "string" } } },
  "a list": [z.string()],
  "a class": Date,
  nothing: null,
  true: true,
};
for (const [name, value] of Object.entries(notASchema)) {
  test(`${name} is refused as a result`, async () => {
    assert.match(await refusalOf(value), /"result" takes a schema/);
  });
}

test("a word asks for a form of text", async () => {
  assert.match(await refusalOf("pdf"), /no word "pdf"\. It takes .*markdown/);
  assert.equal(await formatOf("markdown"), "markdown");
  assert.equal(await read("markdown", null, "# Offer"), "# Offer");
  assert.equal(await formatOf(undefined), undefined);
});

test("data that is read without its schema is given as JSON text", async () => {
  assert.equal(await read(undefined, { units: 3 }), '{"units":3}');
});

test("a written schema asks for what its check reads, not for what it gives", async () => {
  const written = z.toJSONSchema(z.object({ urgent: z.stringbool(), note: z.string().default("none") }));
  const { properties, required } = await sent(written);
  assert.equal((properties as Record<string, Json>)["urgent"]?.["type"], "string");
  assert.deepEqual(required, ["urgent"]);
  assert.deepEqual(await read(written, { urgent: "yes" }), { urgent: true, note: "none" });
});

test("a schema applies its defaults and its transforms to the result", async () => {
  const schema = z.object({ due: z.iso.date().transform((day) => new Date(day)), note: z.string().default("none") });
  assert.deepEqual(await read(schema, { due: "2026-12-27" }), { due: new Date("2026-12-27"), note: "none" });
});
