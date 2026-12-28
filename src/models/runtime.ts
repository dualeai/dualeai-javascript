// Auto-generated from JSON schemas
// ⚠️ Never edit manually
/** What the generated Zod schemas share. */
import { z } from "zod";

export type GeneratedJsonValue =
  null | boolean | number | string | GeneratedJsonValue[] | { [key: string]: GeneratedJsonValue };

type PlainObject = Record<string, unknown>;
/** Reads `value` by `schema`, in the direction of the caller. Zod refuses the whole object once an issue is there. */
type Read = <Value>(schema: z.ZodType<Value>, value: unknown, path: readonly string[]) => Value | undefined;

const plainObjectSchema = z.custom<PlainObject>((input) => {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return false;
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Reflect.ownKeys(input).every(
    (key) => typeof key === "string" && Object.prototype.propertyIsEnumerable.call(input, key),
  );
}, "Expected a plain JSON object");

function plainObjectCodec(transfer: (input: PlainObject, read: Read) => unknown): z.ZodType {
  const through = (run: typeof z.safeDecode) => (input: PlainObject, payload: { issues: unknown[] }) =>
    transfer(input, (schema, value, path) => {
      const { data, error } = run(schema, value);
      for (const issue of error?.issues ?? []) payload.issues.push({ ...issue, path: [...path, ...issue.path] });
      return data;
    }) as PlainObject;
  return z.codec(plainObjectSchema, plainObjectSchema, {
    decode: through(z.safeDecode),
    encode: through(z.safeEncode as typeof z.safeDecode),
  });
}

/** Zod drops a member named `__proto__` from an object, and keeps it in a map. */
export const generatedRecordSchema = <Key extends string, Value>(
  keySchema: z.ZodType<Key>,
  valueSchema: z.ZodType<Value>,
): z.ZodType<Record<Key, Value>> => {
  const entriesSchema = z.map(keySchema, valueSchema);
  return plainObjectCodec((input, read) => {
    const entries = read(entriesSchema, new Map(Object.entries(input)), []) ?? [];
    return Object.assign(Object.create(null), Object.fromEntries(entries));
  }) as z.ZodType<Record<Key, Value>>;
};

/** A number that every JSON reader keeps exact. */
export const generatedNumberSchema = z
  .number()
  .refine((value) => !Number.isInteger(value) || Number.isSafeInteger(value));

export const generatedJsonSchema: z.ZodType<GeneratedJsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    generatedNumberSchema,
    z.string(),
    z.array(generatedJsonSchema),
    generatedRecordSchema(z.string(), generatedJsonSchema),
  ]),
);

/** An object that accepts members of any JSON value beside those of `shape`. */
export const generatedOpenObjectSchema = <const Shape extends z.core.$ZodLooseShape>(
  shape: Shape,
): z.ZodType<z.output<z.ZodObject<Shape>>> => {
  const objectSchema = z.object(shape).catchall(generatedJsonSchema);
  return plainObjectCodec((input, read) => {
    const output = read(objectSchema, input, []);
    if (!Object.hasOwn(input, "__proto__")) return output;
    return { ...output, ["__proto__"]: read(generatedJsonSchema, input["__proto__"], ["__proto__"]) };
  }) as z.ZodType<z.output<z.ZodObject<Shape>>>;
};

const noPrototypeMember = z.custom((value) => value === Object.prototype, "Expected a plain JSON object").optional();

/** Zod lets an unknown member named `__proto__` pass, so the shape declares one that no JSON value can fill. */
export const generatedClosedObjectSchema = <const Shape extends z.core.$ZodLooseShape>(
  shape: Shape,
): z.ZodObject<Shape, z.core.$strict> => z.strictObject({ ...shape, ["__proto__"]: noPrototypeMember } as Shape);

/** Zod checks less than our wire form: it takes the year 0000, and a UUID in capitals. */
export const generatedFormats = {
  date: z.iso.date().refine((value) => !value.startsWith("0000-")),
  "date-time": z.iso.datetime({ offset: true }).refine((value) => !value.startsWith("0000-")),
  email: z.email(),
  uri: z.url(),
  uuid: z.uuid().refine((value) => value === value.toLowerCase()),
};

/** True when `value` holds each member of `names`. */
export const generatedHas = (value: object, ...names: readonly string[]): boolean =>
  names.every((name) => Object.hasOwn(value, name) && (value as PlainObject)[name] !== undefined);

/** Zod gives a wrapper no metadata: it takes that of the schema inside. */
function withMetadataOf<Outer extends z.ZodType>(inner: z.ZodType, outer: Outer): Outer {
  const metadata = inner.meta();
  return metadata === undefined ? outer : outer.meta(metadata);
}

export const generatedOptional = <Schema extends z.ZodType>(schema: Schema): z.ZodOptional<Schema> =>
  withMetadataOf(schema, schema.optional());

export const generatedNullable = <Schema extends z.ZodType>(schema: Schema): z.ZodNullable<Schema> =>
  withMetadataOf(schema, schema.nullable());
