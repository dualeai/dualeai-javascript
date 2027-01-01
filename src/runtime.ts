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
  createHash(algorithm: "sha256"): { update(data: Uint8Array | string): unknown; digest(encoding: "hex"): string };
}

/** `node:async_hooks`, as far as the SDK uses it. */
interface NodeAsyncHooks {
  readonly AsyncLocalStorage: { snapshot(): <R>(work: () => R) => R };
}
/** `node:worker_threads`, as far as the SDK uses it. */
interface NodeWorkerThreads {
  readonly parentPort: Pick<ThreadPort, "on"> | null;
  readonly MessageChannel: new () => { readonly port1: ThreadPort; readonly port2: ThreadPort };
  readonly Worker: new (
    text: string,
    options: {
      readonly eval: true;
      readonly name: string;
      readonly workerData: object;
      readonly env: Readonly<Record<string, string | undefined>>;
      readonly execArgv: readonly string[];
    },
  ) => NodeWorker;
}
interface NodeWorker {
  postMessage(message: unknown, transfer: readonly ThreadPort[]): void;
  on(event: "error", run: (error: unknown) => void): void;
  unref(): void;
}
/** One end of a line between two threads. While it listens, it keeps the process alive, until `unref()`. */
export interface ThreadPort {
  postMessage(message: unknown, transfer?: readonly ArrayBuffer[]): void;
  /** "close": either side closed the line, or its thread ended. */
  on(event: "message" | "close", run: (message: unknown) => void): void;
  off(event: "close", run: () => void): void;
  close(): void;
  ref(): void;
  unref(): void;
}
type Signal = "SIGTERM" | "SIGINT";

interface Globals {
  readonly setImmediate?: (run: () => void) => unknown;
  readonly process?: {
    readonly pid?: number;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly execArgv?: readonly string[];
    getBuiltinModule?(name: string): unknown;
    exit(code: number): never;
    on(event: Signal, run: (signal: Signal) => void): void;
    off(event: Signal, run: (signal: Signal) => void): void;
  };
  /** With the options of Node and Bun: a page has no such second argument. */
  readonly WebSocket?: new (
    url: string,
    options: { protocols: string; headers: Record<string, string>; proxy?: string },
  ) => WebSocket;
  readonly Bun?: unknown;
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
export const nodeWorkerThreads = globals.process?.getBuiltinModule?.("node:worker_threads") as
  NodeWorkerThreads | undefined;
export const nodeAsyncHooks = globals.process?.getBuiltinModule?.("node:async_hooks") as NodeAsyncHooks | undefined;
const nodeOs = globals.process?.getBuiltinModule?.("node:os") as { hostname(): string } | undefined;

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

// A host of Tools

/** The name of this machine, as it gives it. */
export function machineName(): string {
  const name = nodeOs?.hostname().toWellFormed() ?? "";
  // Workers have no machine to name.
  return name === "" ? (globals.navigator?.userAgent ?? "unknown") : name;
}
export function processId(): number | undefined {
  return globals.process?.pid;
}

/** Runs `text` as a thread of Node or Bun. It does not keep the process alive. */
export function startThread(text: string, data: object): NodeWorker {
  if (nodeWorkerThreads === undefined) throw new Error("This runtime has no threads");
  const { env = {}, execArgv = [] } = globals.process ?? {};
  const flags = [...(env["NODE_OPTIONS"] ?? "").split(" "), ...execArgv];
  const worker = new nodeWorkerThreads.Worker(text, {
    eval: true,
    name: "dualeai",
    workerData: data,
    // Node reads the proxy of the environment only when it is told to. Without the options of the process, a file that
    // `--import` loads runs once, not again here: one that opens a port would end the thread.
    env: { ...env, NODE_USE_ENV_PROXY: "1", NODE_OPTIONS: "" },
    execArgv: flags.filter((flag) => NETWORK_FLAG.test(flag)),
  });
  worker.unref();
  return worker;
}
/** A line to it: one end goes there in a message. */
export function lineToThread(): { readonly port1: ThreadPort; readonly port2: ThreadPort } {
  if (nodeWorkerThreads === undefined) throw new Error("This runtime has no threads");
  return new nodeWorkerThreads.MessageChannel();
}
/** The flags of Node that change how a thread reaches the network. It refuses to start with most of the others. */
const NETWORK_FLAG =
  /^--(no-)?(use-system-ca|dns-result-order=.+|network-family-autoselection(-attempt-timeout=\d+)?)$/;

/** They share one listener for each signal: Node takes the eleventh listener of a kind for a leak. */
const stops = new Set<{ readonly run: () => void; isAsked: boolean }>();
function hearSignal(signal: Signal): void {
  const all = [...stops];
  // The code of a shell: 128, plus the number of the signal.
  if (all.some(({ isAsked }) => isAsked)) globals.process?.exit(signal === "SIGINT" ? 130 : 143);
  for (const one of all) {
    one.isAsked = true;
    one.run();
  }
}
/**
 * Calls `run` at the first signal that asks the process to stop. A second one ends the process at once: the system would
 * not, for the first process of a container.
 */
export function onStop(run: () => void): () => void {
  const listen = (change: "on" | "off"): void => {
    globals.process?.[change]("SIGTERM", hearSignal);
    globals.process?.[change]("SIGINT", hearSignal);
  };
  const one = { run, isAsked: false };
  if (stops.size === 0) listen("on");
  stops.add(one);
  return () => {
    if (stops.delete(one) && stops.size === 0) listen("off");
  };
}

/** The process can end before `timer`. */
export function letEndBefore(timer: ReturnType<typeof setTimeout>): void {
  // An object on Node and Bun. Elsewhere it can be a number, which keeps no process.
  (timer as { unref?: () => void }).unref?.();
}
/** Calls `run` once this thread has heard all that already came. */
export function nextTurn(run: () => void): void {
  // Workers can lack it: there, a timer waits a millisecond.
  if (globals.setImmediate === undefined) setTimeout(run, 0);
  else globals.setImmediate(run);
}

/**
 * The class that opens a WebSocket with these headers, for the encryption. Undefined where the encryption takes the one of
 * the platform as it is: a page and Workers give no way to add a header.
 */
// NOTE: on Workers, the WebSocket of a host thus names no SDK outside the encryption, unlike every request.
export function webSocketWith(
  headers: Record<string, string>,
): (new (url: string, protocols: string) => WebSocket) | undefined {
  // Node can run without it.
  if (globals.WebSocket === undefined || onWorkers() || isPage()) return undefined;
  return class extends globals.WebSocket {
    constructor(url: string, protocols: string) {
      const proxy = bunProxyOf(new URL(url));
      super(url, { protocols, headers, ...(proxy !== undefined && { proxy }) });
    }
  };
}

/** The proxy that the environment names. The WebSocket of Bun ignores it, unlike all of Node and the `fetch` of Bun. */
function bunProxyOf({ hostname, host }: URL): string | undefined {
  if (globals.Bun === undefined) return undefined;
  const proxy = readEnv("https_proxy") ?? readEnv("HTTPS_PROXY");
  const direct = (readEnv("no_proxy") ?? readEnv("NO_PROXY") ?? "").split(/[\s,]+/);
  const isDirect = direct.some(
    (name) =>
      name === "*" || name === host || (name !== "" && `.${hostname}`.endsWith(`.${name.replace(/^\*?\./, "")}`)),
  );
  return isDirect ? undefined : proxy;
}
