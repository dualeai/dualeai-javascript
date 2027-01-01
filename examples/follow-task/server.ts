// The site on Node's own server: node examples/follow-task/server.ts, then http://localhost:3000.
// Needs DUALEAI_TOKEN and DUALEAI_AGENT_ID.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import { createSdk } from "dualeai";
import { newTaskId, ownsTask, PAGE, signedInPerson } from "./site.ts";

const sdk = createSdk();

async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const { method, url = "/", headers } = request;
  if (url === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
    return;
  }

  const personId = signedInPerson(headers.host);
  if (personId === null) {
    response.writeHead(401).end();
    return;
  }

  // Another site, open in the same browser, starts no Task.
  if (method === "POST" && headers["sec-fetch-site"] === "cross-site") {
    response.writeHead(403).end();
    return;
  }

  if (method === "POST" && url === "/tasks") {
    const task = await sdk.ask(await text(request), { taskId: newTaskId(personId), streaming: true });
    response.writeHead(201).end(task.taskId);
    return;
  }

  const taskId = url.replace("/tasks/", "");
  if (!ownsTask(personId, taskId)) {
    response.writeHead(404).end();
    return;
  }
  // The same line in Express.
  await sdk.openTask(taskId).toResponse(response);
}

createServer((request, response) => {
  answer(request, response).catch((error: unknown) => {
    console.error(error);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
}).listen(3000, "localhost", () => {
  console.log("http://localhost:3000");
});
