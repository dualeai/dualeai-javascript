// A page that delegates a Task and follows it. The hosts beside this file share it.
import type { DualeAISDK } from "dualeai";

/** It holds no token, and installs nothing. Reload it while the Agent works: it opens the same Task again. */
export const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Follow a Task</title>
<form><label>Question <input name="question" required></label> <button>Send</button></form>
<p id="answer" role="status" style="white-space: pre-wrap"></p>
<script type="module">
const answer = document.querySelector("#answer");
const failed = () => { answer.textContent = "No answer came. Ask again."; };

function follow(taskId) {
  const events = new EventSource("/tasks/" + taskId);
  events.onmessage = ({ data }) => { answer.textContent = JSON.parse(data); };
  events.onerror = () => { if (events.readyState === EventSource.CLOSED) failed(); };
  events.addEventListener("done", ({ data }) => {
    events.close();
    if (JSON.parse(data).status !== "completed") failed();
  });
}

document.querySelector("form").onsubmit = async (event) => {
  event.preventDefault();
  answer.textContent = "";
  const response = await fetch("/tasks", { method: "POST", body: event.target.question.value });
  if (!response.ok) return failed();
  location.hash = await response.text();
  follow(location.hash.slice(1));
};
if (location.hash !== "") follow(location.hash.slice(1));
</script>
</html>`;

/**
 * Put your own sign-in here: read the session of the request, and give the ID of its person, or null for nobody. This one
 * knows one person, whoever comes by the name `localhost`. It protects nothing: a request written by hand can give it.
 */
export function signedInPerson(host: string | undefined): string | null {
  return host?.replace(/:\d+$/, "") === "localhost" ? "person-1" : null;
}

/** The server builds the ID of a Task from the ID of the person, which must hold only letters, digits, "_" or "-". */
export function newTaskId(personId: string): string {
  return `${personId}_${crypto.randomUUID()}`;
}

/** Whoever knows the ID of a Task could read it, so check its owner before you open it. */
export function ownsTask(personId: string, taskId: string): boolean {
  // All that stands before the random part: "ann" does not own the Tasks of "ann_marie".
  return taskId.slice(0, taskId.lastIndexOf("_")) === personId;
}

/** The whole site, for a host that speaks `Request` and `Response`. */
export async function answer(sdk: DualeAISDK, request: Request): Promise<Response> {
  const { host, pathname } = new URL(request.url);
  if (pathname === "/") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });

  const personId = signedInPerson(host);
  if (personId === null) return new Response(null, { status: 401 });

  // Another site, open in the same browser, starts no Task.
  if (request.method === "POST" && request.headers.get("sec-fetch-site") === "cross-site") {
    return new Response(null, { status: 403 });
  }

  if (request.method === "POST" && pathname === "/tasks") {
    // Once `ask()` resolves, the Task goes on by itself: this request can end.
    const { taskId } = await sdk.ask(await request.text(), { taskId: newTaskId(personId), streaming: true });
    return new Response(taskId, { status: 201 });
  }

  const taskId = pathname.replace("/tasks/", "");
  if (!ownsTask(personId, taskId)) return new Response(null, { status: 404 });
  return sdk.openTask(taskId).toResponse();
}
