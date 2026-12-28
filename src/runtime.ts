// What differs from one place to another. A built-in module of Node is asked for while the program runs: an import
// would break the same file in a page.

/** `node:fs`, as far as the SDK uses it. */
interface NodeFs {
  openAsBlob(path: string): Promise<Blob>;
  readonly promises: {
    stat(path: string): Promise<{ readonly size: number; readonly mtimeMs: number; isFile(): boolean }>;
  };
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

// Both are undefined where the modules of Node are absent, such as in a page.
export const nodeFs = globals.process?.getBuiltinModule?.("node:fs") as NodeFs | undefined;
export const nodeCrypto = globals.process?.getBuiltinModule?.("node:crypto") as NodeCrypto | undefined;

/**
 * A variable of the environment. Undefined when it is absent or empty. A tool that bundles a page writes the value of
 * `process.env.NAME` into the page: reading by a name that comes from outside keeps a secret out of it.
 */
export function readEnv(name: string): string | undefined {
  const value = globals.process?.env?.[name];
  return value === "" ? undefined : value;
}

/** Cloudflare Workers. They can also say that they are Node, so ask this first. */
export function onWorkers(): boolean {
  return globals.navigator?.userAgent === "Cloudflare-Workers";
}

/** A page, or a web worker of a page: whoever visits it can read what the program holds. */
export function isPage(): boolean {
  // Every worker of a page has this function, also the one that cannot use it.
  return globals.window?.document !== undefined || (typeof globals.importScripts === "function" && !onWorkers());
}
