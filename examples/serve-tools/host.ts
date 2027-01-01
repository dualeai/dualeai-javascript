// Serves the Tool of `tools.ts` to every Task of the Agent, until SIGTERM or Ctrl+C. Needs DUALEAI_TOKEN and
// DUALEAI_AGENT_ID.
import { createSdk } from "dualeai";
import { declareTools } from "./tools.ts";

const sdk = createSdk({ maxConcurrentTools: 10 });
declareTools(sdk);
await sdk.serveTools();
// Close your own connections here, such as those to your database. A function that still runs would keep the process.
process.exit();
