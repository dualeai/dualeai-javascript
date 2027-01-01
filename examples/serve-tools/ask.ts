// Delegates a Task that needs the Tool of `host.ts`, and declares none. Needs DUALEAI_TOKEN and DUALEAI_AGENT_ID.
import { createSdk } from "dualeai";

const sdk = createSdk();
const task = await sdk.ask("What is the state of order 1042?");
console.log(await task.result());
await sdk.close();
