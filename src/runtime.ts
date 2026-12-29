// What differs from one place to another. A built-in module of Node is asked for at run time: an import would break the
// same file in a page.

/** `node:fs`, as far as the SDK uses it. */
interface NodeFs {
  openAsBlob(path: string): Promise<Blob>;
  readonly promises: {
    stat(path: string): Promise<{ readonly size: number; readonly mtimeMs: number; isFile(): boolean }>;
    readFile(path: string, encoding: "utf8"): Promise<string>;
  };
}
/** `node:path`, as far as the SDK uses it. */
interface NodePath {
  resolve(path: string): string;
}
/** `node:crypto`, as far as the SDK uses it. */
interface NodeCrypto {
  createHash(algorithm: "sha256"): { update(data: Uint8Array): unknown; digest(encoding: "hex"): string };
}

interface Globals {
  readonly process?: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    getBuiltinModule?(name: string): unknown;
  };
  readonly navigator?: { readonly userAgent?: string };
  readonly window?: { readonly document?: unknown };
  readonly importScripts?: unknown;
}
const globals = globalThis as unknown as Globals;

// Each is undefined where the modules of Node are absent, such as in a page.
// TODO: nothing checks whether a path works on Cloudflare Workers, whose `node:fs`, with `nodejs_compat` and a
// compatibility date of 2025-09-01 or later, holds the bundled files under `/bundle`. The README says that Workers reads
// files only from memory.
export const nodeFs = globals.process?.getBuiltinModule?.("node:fs") as NodeFs | undefined;
export const nodePath = globals.process?.getBuiltinModule?.("node:path") as NodePath | undefined;
export const nodeCrypto = globals.process?.getBuiltinModule?.("node:crypto") as NodeCrypto | undefined;

/**
 * A variable of the environment. Undefined when it is absent or empty. A tool that bundles a page writes the value of
 * `process.env.NAME` into the page: reading by a name that comes from outside keeps a secret out of it. Only the
 * environment's own names: another package that adds a name to every object chooses no setting.
 */
export function readEnv(name: string): string | undefined {
  const env = globals.process?.env;
  const value = env !== undefined && Object.hasOwn(env, name) ? env[name] : undefined;
  return value === "" ? undefined : value;
}

/** Cloudflare Workers. They can also say that they are Node, so ask this first. */
export function onWorkers(): boolean {
  return globals.navigator?.userAgent === "Cloudflare-Workers";
}

/** A page, or a web worker of a page: whoever visits it can read all that it holds. */
export function isPage(): boolean {
  // Every worker of a page has this function, also the one that cannot use it.
  return globals.window?.document !== undefined || (typeof globals.importScripts === "function" && !onWorkers());
}
