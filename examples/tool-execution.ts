// Declares one Tool, and delegates a Task that calls it. Needs DUALEAI_TOKEN and DUALEAI_AGENT_ID.
import { createSdk } from "dualeai";
import { z } from "zod";

const sdk = createSdk();

sdk.tool(
  {
    name: "lookup_stock",
    description: "Return the units available for one product.",
    inputSchema: z.object({ sku: z.string().describe("Product code, such as sku-widget") }),
    timeoutMs: 30_000,
  },
  ({ sku }) => ({ sku, available: 12 }),
);

const task = await sdk.ask("Use lookup_stock to report the units available for sku-widget.");
console.log(await task.result());
await sdk.close();
