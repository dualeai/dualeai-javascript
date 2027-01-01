// A server with a token for each of its customers: `support/host-process.ts` starts it. The test makes one call for each
// `called` that this process waits for, in the same order.
import { fileURLToPath } from "node:url";
import { setImmediate as turn } from "node:timers/promises";
import type { Worker } from "node:worker_threads";
import { createSdk, type DualeAISDK } from "dualeai";
import { z } from "zod";

// The test that started this process can end without it, such as when its run is stopped, or when Bun gives it up.
setTimeout(() => process.exit(1), 30_000).unref();

const threads: Worker[] = [];
process.on("worker", (thread) => threads.push(thread));

const LOOKUP = {
  name: "lookup_stock",
  description: "Return the units available.",
  inputSchema: z.object({ sku: z.string() }),
  timeoutMs: 60_000,
};
const [a = "", b = "", c = ""] = (process.env["TOKENS"] ?? "").split(" ");
function serve(sdk: DualeAISDK) {
  const called = Promise.withResolvers<undefined>();
  sdk.tool(LOOKUP, () => {
    called.resolve(undefined);
    return "3 units";
  });
  const served = sdk.serveTools();
  served.catch(() => undefined);
  return { served, called: called.promise, close: () => sdk.close() };
}

const [first, second] = [serve(createSdk({ token: a })), serve(createSdk({ token: b }))];
await Promise.all([first.called, second.called]);
// The host of this token already runs, and trusts other roots than this one.
const trustedRootsFile = fileURLToPath(new URL("../../resources/trusted_roots.pem", import.meta.url));
const wary = serve(createSdk({ token: a, trustedRootsFile }));
console.log(await wary.served.catch((error: unknown) => (error as Error).message));
await serve(createSdk({ token: b, agentId: "archive-desk" })).called;
await first.close();
// The host of the first one is forgotten here.
const third = serve(createSdk({ token: c }));
await third.called;
const again = serve(createSdk({ token: a }));
await again.called;
await again.close();
console.log(`${threads.length} thread`);

// This one offers its Tools while the thread ends: a first call reads the trusted roots, which it then has at once.
const late = createSdk({ token: a });
await late.libraries.list().catch(() => undefined);
const lost = [second, third, serve(late)];
await turn();
await threads[0]?.terminate();
for (const { served } of lost) console.log(await served.catch((error: unknown) => (error as Error).message));
const last = serve(createSdk({ token: a, agentId: "report-desk" }));
await last.called;
console.log(`${threads.length} threads`);
// Each SDK stays open: a thread without a registration holds no process.
await last.close();
