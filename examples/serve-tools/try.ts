// Calls the Tool of `tools.ts` by hand, as the model does: for a person, then for somebody else. Needs no token.
import { createMockSdk } from "dualeai/testing";
import { declareTools } from "./tools.ts";

const sdk = createMockSdk();
declareTools(sdk);
for (const id of ["user:ana", "user:ben"]) {
  console.log(id, await sdk.callTool("read_order", { orderId: "1042" }, { startedBy: { id } }));
}
