// Creates a Library, adds a document, and reads both back. Needs DUALEAI_TOKEN and DUALEAI_AGENT_ID.
import { createSdk } from "dualeai";

const agentId = process.env.DUALEAI_AGENT_ID;
if (agentId === undefined) throw new Error("Set DUALEAI_AGENT_ID.");

const sdk = createSdk();
const { id } = await sdk.libraries.create({ path: `agent/${agentId}/library-management/${crypto.randomUUID()}` });
const library = await sdk.libraries.update(id, { tags: { purpose: "example" } });
console.log(`Library ${library.id}: ${library.path}`);

await sdk.libraries.upload(library.id, [
  {
    data: new TextEncoder().encode("Synthetic retention policy\nKeep example records for 30 days.\n"),
    filename: "synthetic-policy.txt",
    description: "Synthetic retention policy",
  },
]);

let cursor: string | null = null;
do {
  const page = await sdk.libraries.listDocuments(library.id, { cursor });
  for (const { documentId } of page.documents) {
    const document = await sdk.libraries.waitForDocument(library.id, documentId);
    console.log(`${document.filename}: ${document.failure?.detail ?? document.status}`);
  }
  cursor = page.nextCursor;
} while (cursor !== null);

console.log("The Library stays until a person who can delete it does so in the Dashboard.");
