// Keeps the text and the status of an answer apart, as a screen shows them. Needs DUALEAI_TOKEN and DUALEAI_AGENT_ID.
import { createSdk, DualeAIError, TaskStoppedError } from "dualeai";

interface View {
  text: string;
  status: "waiting" | "writing" | "complete" | "stopped" | "failed";
}

/** Stands for your own screen. */
function show(view: View): void {
  console.log(`[${view.status}] ${view.text}`);
}

const sdk = createSdk();
const view: View = { text: "", status: "waiting" };
show(view);

try {
  const task = await sdk.ask("Tell a short story about a person and a robot who work together.", { streaming: true });
  for await (const text of task.streamText()) {
    // The whole text replaces the earlier one: never add the two.
    view.text = text;
    view.status = "writing";
    show(view);
  }
  // The loop ended without an error, so the last text is the final one.
  view.status = "complete";
} catch (error) {
  if (!(error instanceof DualeAIError)) throw error;
  view.status = error instanceof TaskStoppedError ? "stopped" : "failed";
}
show(view);
