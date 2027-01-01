// A process that hosts Tools, as a customer runs one: `support/host-process.ts` starts it. Only its waits are shorter.
import { once } from "node:events";
import { existsSync, writeSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Worker } from "node:worker_threads";
import { z } from "zod";
import { TIMING } from "../../dist/context.js";
import { connectedSdk } from "../../dist/sdk.js";
import type { HostSettings } from "../support/host-process.ts";

// The test that started this process can end without it, such as when its run is stopped, or when Bun gives it up.
const LIFE_MS = 30_000;
setTimeout(() => process.exit(1), LIFE_MS).unref();

let thread: Worker | undefined;
process.on("worker", (one) => (thread = one));

const { waits, work, hasLargeTools } = JSON.parse(process.env["HOST_SETTINGS"] ?? "") as HostSettings;
const sdk = connectedSdk(undefined, { ...TIMING, host: { ...TIMING.host, ...waits } });

const one = (name: string) => ({
  name,
  description: "Work for a while.",
  inputSchema: z.object({ amount: z.number() }),
  timeoutMs: 60_000,
});
sdk.tool(one("compute"), ({ amount }) => {
  // Now, and not after the loop.
  writeSync(1, `computing ${amount}\n`);
  // The test decides how long it holds this thread.
  while (performance.now() < LIFE_MS && !existsSync(join(process.env["HOST_FOLDER"] ?? "", String(amount))));
  return "computed";
});
sdk.tool(one("wait"), async ({ amount }, { signal }) => {
  console.log(`waiting ${amount} ms`);
  await delay(amount, undefined, { signal });
  return "waited";
});
sdk.tool(one("never"), () => {
  console.log("never ends");
  return new Promise(() => undefined);
});
sdk.tool(one("write"), ({ amount }) => "x".repeat(amount));
sdk.tool(one("outlive"), async (_input, { signal }) => {
  // Nobody sends this message: the thread of the connection throws on it, and ends by itself.
  thread?.postMessage(null);
  await once(signal, "abort");
  return "late";
});
for (let index = 0; hasLargeTools && index < 15; index += 1) {
  const inputSchema = z.object({ amount: z.number().describe("x".repeat(15_400)) });
  sdk.tool({ ...one(`large_${index}`), inputSchema }, () => "done");
}

try {
  if (work === "asks") await sdk.ask("Work.", { taskId: "order-1043" });
  if (work === "ask" || work === "asks") {
    console.log("The result:", await (await sdk.ask("Work.", { taskId: "order-1042" })).result());
  } else if (work === "send") {
    await sdk.ask("Work.", { taskId: "order-1042" });
  } else {
    if (work === "later") await (await sdk.ask("Work.", { taskId: "order-1042" })).result();
    await sdk.serveTools();
    console.log("serveTools() returned");
    if (work === "exit") process.exit();
  }
} catch (error) {
  console.log(String(error));
  process.exitCode = 1;
}
