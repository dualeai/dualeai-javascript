// The Tools of a shop: one reads the stock, one reserves units once, one hides a secret from the model.
// Needs DUALEAI_TOKEN and DUALEAI_AGENT_ID.
import { createSdk } from "dualeai";
import { z } from "zod";

const sdk = createSdk();
const sku = z.string().min(1).describe("Product code, such as sku-widget");

// Stands for your database. It lives in memory, so a restart forgets it.
const stock = new Map([
  ["sku-widget", 120],
  ["sku-gadget", 4],
]);
const reservations = new Map<string, { reserved: number; left: number }>();
const MAX_PRICE_CENTS = 50_000;

sdk.tool(
  {
    name: "lookup_stock",
    description: "Return the units in stock for one product.",
    inputSchema: z.object({ sku }),
    timeoutMs: 30_000,
  },
  (input) => ({ sku: input.sku, available: stock.get(input.sku) ?? 0 }),
);

sdk.tool(
  {
    name: "reserve_units",
    description: "Reserve units of one product for an order. Takes them out of the stock.",
    inputSchema: z.object({ orderId: z.string().min(1), sku, units: z.int().min(1).max(1_000) }),
    timeoutMs: 30_000,
  },
  ({ orderId, sku, units }) => {
    // The same call can come twice, so the key names the reservation: one for each product of an order. In production,
    // one transaction of your database writes the key and the new stock.
    const key = JSON.stringify([orderId, sku]);
    const known = reservations.get(key);
    if (known !== undefined) return known;
    const available = stock.get(sku) ?? 0;
    // A refusal is an answer: return it. An error would show a failure in your log.
    if (units > available) return `Refused: only ${available} units of ${sku} are left.`;
    const reservation = { reserved: units, left: available - units };
    stock.set(sku, reservation.left);
    reservations.set(key, reservation);
    return reservation;
  },
);

sdk.tool(
  {
    name: "adjust_price",
    description: "Change the list price of one product, in cents.",
    inputSchema: z.object({ sku, priceCents: z.int().min(1) }),
    timeoutMs: 30_000,
  },
  (input) => {
    try {
      return writePrice(input.sku, input.priceCents);
    } catch (error) {
      // The model reads the name and the message of an error: throw one that is safe to read. Your log also has the cause.
      throw new Error(`The price is refused: the highest one is ${MAX_PRICE_CENTS} cents`, { cause: error });
    }
  },
);

/** Stands for your pricing service, whose error quotes a password. */
function writePrice(sku: string, priceCents: number): { sku: string; priceCents: number } {
  if (priceCents > MAX_PRICE_CENTS) throw new Error("refused by postgresql://pricing:not-a-real-password@db.invalid");
  return { sku, priceCents };
}

for (const objective of [
  "How many units of sku-widget are in stock?",
  "Reserve 5 units of sku-widget for order 42, then say how many are left.",
  "Set the price of sku-gadget to 90000 cents.",
]) {
  const task = await sdk.ask(objective, { priority: "fast" });
  console.log(`> ${objective}\n${await task.result()}\n`);
}
await sdk.close();
