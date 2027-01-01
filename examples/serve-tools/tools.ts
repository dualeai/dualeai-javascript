// The Tools of `host.ts`, which `try.ts` calls by hand. A Tool uses only its arguments and your own systems: any host can
// run the next call.
import type { DualeAISDK } from "dualeai";
import { z } from "zod";

// Stands for your database. The service account supplied with an Agent has the ID of this Agent.
const orders = new Map([
  [
    "1042",
    { state: "shipped on 18 December", readers: ["user:ana", `service_account:${process.env["DUALEAI_AGENT_ID"]}`] },
  ],
]);

export function declareTools(sdk: DualeAISDK): void {
  sdk.tool(
    {
      name: "read_order",
      description: "Read the state of one order by its number.",
      inputSchema: z.object({ orderId: z.string() }),
      timeoutMs: 30_000,
    },
    ({ orderId }, { startedBy }) => {
      const order = orders.get(orderId);
      // The same answer for an order that does not exist, so that it says nothing of the orders of others.
      return order?.readers.includes(startedBy.id) ? order.state : "No such order for this account.";
    },
  );
}
