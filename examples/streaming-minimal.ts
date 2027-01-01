// Prints an answer while it is written. Needs DUALEAI_TOKEN and DUALEAI_AGENT_ID.
import { createSdk } from "dualeai";

const sdk = createSdk();
const task = await sdk.ask("Write a short poem.", { streaming: true });

let printed = "";
for await (const text of task.streamText()) {
  // Each step gives the whole text so far. A terminal cannot take back what it printed, so a corrected text comes again.
  process.stdout.write(text.startsWith(printed) ? text.slice(printed.length) : `\n[corrected]\n${text}`);
  printed = text;
}
console.log();
