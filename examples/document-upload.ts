// Sends a file with a Task: node examples/document-upload.ts path/to/file.pdf.
// Needs DUALEAI_TOKEN and DUALEAI_AGENT_ID.
import { basename } from "node:path";
import { createSdk, fromPath, LibraryUploadError } from "dualeai";

const [path] = process.argv.slice(2);
if (path === undefined) throw new Error("Usage: node examples/document-upload.ts <path>");

const sdk = createSdk();
try {
  // Resolves once Duale AI can read the file and has accepted the Task. This can take minutes.
  const task = await sdk.ask("Summarize the attached document and list its main sections.", {
    files: [fromPath(path, `Document: ${basename(path)}`)],
    routing: { targetAccuracy: 0.3, costSensitivity: 1 },
  });
  console.log(await task.result());
} catch (error) {
  if (!(error instanceof LibraryUploadError)) throw error;
  // No Task started. The message names the file, and the trace ID lets the support of Duale AI find the failure.
  console.error(`${error.message} Trace ID: ${error.traceId ?? "none"}`);
  process.exitCode = 1;
}
