// The start of the thread that holds the connections. The build puts it, with all that it imports, in one text.
import { nodeWorkerThreads } from "../runtime.js";
import type { ThreadPort } from "../runtime.js";
import { exchange } from "./exchange.js";
import type { ExchangeFacts } from "./exchange.js";
import { threadPort } from "./port.js";

/** What the thread gets for each token: its exchange speaks on a line of its own. */
export interface NewHost {
  readonly facts: ExchangeFacts;
  readonly port: ThreadPort;
}

nodeWorkerThreads?.parentPort?.on("message", (message) => {
  const { facts, port } = message as NewHost;
  void exchange(threadPort(port), facts);
});
