// Where the exchange of a host runs: on Node and Bun in a thread, which all of them share, on Workers beside the functions.
import text from "#thread";
import wasm from "#wasm";
import type { Timing } from "../context.js";
import type { Trust } from "../events/http-transport.js";
import { ConfigurationError, DualeAIError } from "../exceptions.js";
import { lineToThread, onWorkers, startThread } from "../runtime.js";
import { FILE_OF_A_HOST } from "../trusted-roots.js";
import { exchange } from "./exchange.js";
import type { ExchangeFacts } from "./exchange.js";
import { linkedPorts, threadPort } from "./port.js";
import type { ToExchange, ToFunctions } from "./port.js";
import { ProcessHost } from "./process-host.js";
import type { StartExchange } from "./process-host.js";
import type { NewHost } from "./thread.js";

export type FindHost = (trust: Trust, token: string, timing: Timing) => ProcessHost;

/**
 * Duale AI sees one host for each token. Found by address, trusted roots and whole token: an SDK never uses a connection
 * whose key it would refuse.
 */
export function hostTable(create: FindHost): FindHost {
  const hosts = new Map<string, ProcessHost>();
  return ({ endpoint, roots }, token, timing) => {
    const key = JSON.stringify([endpoint, roots.fingerprints, token]);
    let host = hosts.get(key);
    if (host === undefined) {
      // A server can have one token for each of its customers.
      for (const [other, one] of hosts) {
        if (!one.isIdle) continue;
        one.close();
        hosts.delete(other);
      }
      const file = roots.file === null ? null : FILE_OF_A_HOST;
      host = create({ endpoint, roots: { ...roots, file } }, token, timing);
      hosts.set(key, host);
    }
    return host;
  };
}
/** For all the SDK objects of the process. */
const hostOfProcess = hostTable(
  (trust, token, timing) => new ProcessHost(inThread({ ...trust, token, timing: timing.host }), timing),
);
/** The host of this process, or on Workers a new one: there, a request cannot use the connection of another one. */
export const findHost: FindHost = (trust, token, timing) =>
  onWorkers()
    ? hostBeside(trust, token, { ...timing, host: { ...timing.host, lingerMs: 0 } })
    : hostOfProcess(trust, token, timing);

/** A host whose exchange runs on the thread of its functions. */
export const hostBeside: FindHost = (trust, token, timing) => {
  const start: StartExchange = () => {
    const [functions, own] = linkedPorts();
    void exchange(own, { ...trust, token, timing: timing.host });
    return { ...functions, hold: () => undefined, close: () => undefined };
  };
  return new ProcessHost(start, timing);
};

interface Thread {
  readonly worker: ReturnType<typeof startThread>;
  /** The error that ended it. */
  failure: unknown;
}
/** One for every token, since each thread takes much memory. Undefined until the first Tool, and once it ended. */
let shared: Thread | undefined;

function inThread(facts: ExchangeFacts): StartExchange {
  return (failed) => {
    const thread = (shared ??= started());
    const { port1: port, port2: theirs } = lineToThread();
    const ended = (): void => {
      if (shared === thread) shared = undefined;
      failed(new DualeAIError("The thread that holds the connection to Duale AI ended.", { cause: thread.failure }));
    };
    port.on("close", ended);
    thread.worker.postMessage({ facts, port: theirs } satisfies NewHost, [theirs]);
    return {
      ...threadPort<ToExchange, ToFunctions>(port),
      hold(isHeld) {
        if (isHeld) port.ref();
        else port.unref();
      },
      close() {
        port.off("close", ended);
        port.close();
      },
    };
  };
}

function started(): Thread {
  try {
    // The text of the thread holds no WebAssembly, so that the package holds it once.
    const started: Thread = { worker: startThread(text, { wasm: wasm() }), failure: undefined };
    started.worker.on("error", (error) => {
      started.failure = error;
    });
    return started;
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ERR_ACCESS_DENIED") throw error;
    const message =
      "SDK Tools need a thread of their own, which the permissions of Node refuse. Beside --permission, give --allow-worker, --allow-fs-read for the files of your process, and, from Node 25, --allow-net.";
    throw new ConfigurationError(message, { cause: error });
  }
}
