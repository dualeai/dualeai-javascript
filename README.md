# Duale AI JavaScript SDK

[![CodSpeed](https://img.shields.io/endpoint?url=https://codspeed.io/badge.json)](https://codspeed.io/dualeai/dualeai-javascript?utm_source=badge)

[Duale AI](https://duale.ai) lets companies delegate work to AI. With `dualeai`, you delegate a Task from JavaScript or TypeScript in one call, and get back a result that is checked against your schema and has its type.

A Task is one request, with its own ID, objective, deadline, and result. An Agent of Duale AI does the work:

- **The Agent comes ready to work.** Every Task can search the web, run code, read your documents, split its work, and use what earlier Tasks taught the Agent. A safety check reads each action before it runs, and its result before the Agent does.
- **You name no model.** Say how much accuracy, speed, and cost matter. Duale AI chooses among the models that your administrator enabled, from any maker, and tries another one when a model fails. For each Task, `llmCost()` estimates what your model providers charge.
- **The work outlives your process.** After a restart, the Task ID is enough to check, read, stop, or continue the Task. For 30 days, a retry with the same ID never starts it twice.
- **Your functions stay where they are.** A Task calls them in your own processes, which keep their keys and need no public address. Each call says who started the Task.
- **Your data is protected with nothing to set.** Requests and results are [encrypted end to end](https://duale.ai/en/docs/security/end-to-end-encryption) between the SDK and Duale AI, on top of HTTPS. What Duale AI stores stays [encrypted in the European Union, or on your servers](https://duale.ai/en/product/security), and trains no model.

**Build:** [Result](#choose-the-form-of-the-result) · [Deadline, priority, and routing](#say-what-matters-for-a-task) · [Live text](#show-the-text-while-it-is-written) · [Web page](#show-a-task-in-a-web-page) · [Files](#send-files) · [Open, continue, or stop a Task](#open-a-task-again) · [Status and LLM cost](#see-the-status-and-the-llm-cost-of-a-task) · [Safe retry](#retry-without-a-second-task) · [Your functions](#let-a-task-call-your-functions) · [Libraries](#keep-documents-in-a-library) · [Tests](#test-without-a-network)

**Operate:** [Errors](#handle-a-failure) · [Configuration](#configure-the-sdk) · [Where it runs](#where-it-runs) · [Versions](#versions) · [Project links](#project-links)

## Before you begin

You need Node 24 or 26, or Bun 1.4 or 1.5, with `import` or `require()`. The SDK also runs on [Workers and Lambda](#where-it-runs). The [first example](#run-a-first-task) needs no account and no token.

For a live Task, ask your administrator for these. If your company is new to Duale AI, start at [duale.ai](https://duale.ai).

- **An Agent, with its ID.** The Agent holds the permissions of its Tasks, the Tools, and the memory. It has no prompt: each request holds the whole objective. The documentation calls it an Agent Identity, and shows how to [create one](https://duale.ai/en/docs/identity/credentials-and-lifecycle#create-an-agent-identity-without-changing-its-identifier-later).
- **A service token, which signs the SDK in.** Ask for a token of the service account supplied with your Agent: it works with this Agent alone.
- **At least one enabled model**, in your organization's [model pool](https://duale.ai/en/docs/model-routing/plan-deployment). Its provider bills the model calls to your organization's own account.
- **Money in your organization's prepaid wallet**, after the [free minutes of each month](https://duale.ai/en/product/pricing), which count at standard speed. The wallet pays for the time of your Tasks, and for the files that you store above the free amount.

## Install

```bash
npm install dualeai zod
```

The examples use Zod. The SDK takes [other schemas](#choose-the-form-of-the-result) too.

## Run a first Task

Without a token, `createMockSdk()` plays the Agent, and gives the answer that you write in it. Save this as `quickstart.mts`:

```ts
import { createMockSdk } from "dualeai/testing";
import { z } from "zod";

const Decision = z.object({ supplier: z.string(), reason: z.string() });

const sdk = createMockSdk(() => ({ supplier: "Supplier B", reason: "It delivers within 4 weeks." }));
const task = await sdk.ask(
  `Recommend one supplier for 500 office chairs that we need in 4 weeks.
  Supplier A: 92 euros for each chair, delivered in 6 weeks.
  Supplier B: 104 euros for each chair, delivered in 2 weeks.`,
  { result: Decision },
);
console.log(task.taskId);

const { supplier, reason } = await task.result();
console.log(`${supplier}: ${reason}`);
```

Run it with `node quickstart.mts` or `bun quickstart.mts`. It prints the Task ID, then the decision:

```text
3f6c2a1e-8b4d-4c7a-9e15-2d8b0f6a4c93
Supplier B: It delivers within 4 weeks.
```

- `ask()` resolves when Duale AI has accepted the Task. From then on, your process can end without losing it.
- `result()` waits for the end of the Task, then gives the result, checked against `Decision` and with its type.

Now let your Agent answer. In `quickstart.mts`, these two lines replace the import of `createMockSdk` and the line that begins with `const sdk =`:

```ts
import { createSdk } from "dualeai";

const sdk = createSdk();
```

The Task is now live, and costs its time and its model calls:

```bash
export DUALEAI_TOKEN=dualeai_your_token_here
export DUALEAI_AGENT_ID=your-agent-id
node quickstart.mts
```

The SDK reads no `.env` file. Bun does, and so does `node --env-file=.env quickstart.mts`.

The other examples use this `sdk`, `z`, and `Decision`. Put their lines in place of those that follow `const sdk =`.

## Choose the form of the result

The option `result` takes a schema for an object, a list, or a single value:

```ts
const Questions = z.array(z.object({ question: z.string(), why: z.string() }));

const task = await sdk.ask("List five questions to ask a new supplier before the first order.", { result: Questions });
for (const { question, why } of await task.result()) console.log(`${question} (${why})`);
```

| `result`                                                                                                            | What `task.result()` gives                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| A schema from Zod 4.2 or later, or from ArkType 2.1.28 or later                                                     | The checked value, with its type                                                                                                              |
| `z.toJSONSchema(schema)` for Zod Mini, or `toStandardJsonSchema(schema)` from `@valibot/to-json-schema` for Valibot | The same                                                                                                                                      |
| A plain JSON Schema                                                                                                 | A value that Duale AI checked, typed as `JsonValue`                                                                                           |
| `"markdown"`, `"html"`, `"csv"`, `"json"`, `"xml"`, or `"yaml"`                                                     | Text in that form                                                                                                                             |
| Nothing, or `"text"`                                                                                                | Plain text, with hidden characters that [mark it as written by software](https://duale.ai/en/docs/content-marking). The other forms have none |

JSON has no date, so a schema with one is refused. Ask for text instead, with `z.iso.date()`.

## Say what matters for a Task

```ts
const task = await sdk.ask("Compare the warranty terms of the three largest makers of office chairs.", {
  deadline: new Date(Date.now() + 10 * 60_000),
  priority: "fast",
  routing: { targetAccuracy: 0.85, speedPreference: 0.5, costSensitivity: 0.2 },
});
```

- **`deadline`** says when the Task must end. The default is 30 minutes, and the time spent waiting to start counts. A time closer than 3 minutes, or later than 30 days, becomes that limit without an error. Near the deadline, the Agent answers from the work done so far, or the Task fails.
- **`priority`** takes `"fast"`, which waits less, at the fast price. The default is `"standard"`.
- **`routing`** says what weighs more in the choice of a model, from 0 to 1. The numbers are [preferences, not percentages](https://duale.ai/en/docs/model-routing/contract-and-limits#set-preferences-inside-the-pool), and each has a default. To name the kind of work, such as `requiredCapabilities: ["legal"]`, see [task capabilities](https://duale.ai/en/docs/model-routing/task-capabilities).

The objective holds 100,000 characters at most. Longer material goes in [`files`](#send-files).

## Show the text while it is written

```ts
const task = await sdk.ask("Write a short description of a folding desk.", { streaming: true });
for await (const text of task.streamText()) {
  console.clear();
  console.log(text);
}
```

Each step gives the whole text so far, so show it in place of the one before. The last step is always the final text, or the loop throws the error of the Task. Only plain text and `"markdown"` stream, with a model that can. Otherwise, only the final text arrives.

## Show a Task in a web page

The browser needs no token and installs nothing. Your server delegates the Task, then passes it on to the page:

```ts
export async function startTask(personId: string, question: string): Promise<string> {
  const taskId = crypto.randomUUID();
  await saveOwner(taskId, personId);
  await sdk.ask(question, { taskId, streaming: true });
  return taskId; // The page can open the Task from now on
}

export async function followTask(personId: string, taskId: string): Promise<Response> {
  // Duale AI knows your Agent, not your visitors: your server says who owns a Task.
  if (!(await ownsTask(personId, taskId))) return new Response(null, { status: 404 });
  return sdk.openTask(taskId).toResponse();
}
```

`saveOwner` and `ownsTask` are your own functions. In Express, refuse with `res.sendStatus(404)`, and end with `await sdk.openTask(taskId).toResponse(res)`, which also takes the response of Node's own server.

The page reads the text with `EventSource`. After a reload, it gets the text so far, then the rest. `output` and `showError` are yours:

```js
const events = new EventSource(`/tasks/${taskId}`);
events.onmessage = ({ data }) => {
  output.textContent = JSON.parse(data); // The whole text so far
};
events.addEventListener("done", ({ data }) => {
  events.close();
  if (JSON.parse(data).status !== "completed") showError();
});
events.onerror = () => {
  if (events.readyState === EventSource.CLOSED) showError(); // Your server refused, for example with a 404
};
```

`done` comes last, with only the status: `completed`, `stopped`, or `failed`. To send a checked result, open the Task with its schema: `sdk.openTask(taskId, { result: Decision })`. The page then gets one message, the whole result as JSON, before `done`.

**Behind your page, a visitor can reach all that the Agent can read**, its earlier Tasks and files included. So use one Agent, with `createSdk({ token, agentId })`, [for each end customer](https://duale.ai/en/docs/libraries/design#serve-several-end-customers-from-one-tenant) whose conversations and files must stay apart, or one for all visitors when they tell it nothing private. Build each Task ID on your server, and check who owns a Task before you open it, as the whole site in [`follow-task/`](https://github.com/dualeai/dualeai-javascript/tree/main/examples/follow-task) does.

## Send files

```ts
import { fromPath } from "dualeai";

const task = await sdk.ask("Which clauses changed between these two contracts?", {
  files: [fromPath("2025.pdf", "Contract in force"), fromPath("2026.pdf", "Proposed contract")],
});
console.log(await task.result());
```

`ask()` sends the files, waits until Duale AI can read them, then starts the Task. This can take minutes. The Agent reads the name and the description of each file.

- For data in memory, give `{ data, filename, description }`, where `data` is a `Blob` or a `Uint8Array`. A `File` from a form works as it is.
- Only `fromPath()` reads the disk, so never give it a path that a visitor chose.
- Files travel over HTTPS, and Duale AI stores them encrypted.
- They stay in a [Library](#keep-documents-in-a-library) that later Tasks of the same Agent can read, until someone deletes them.
- When you retry with the same Task ID, a file that arrived is not sent twice. The SDK recognizes it by the tag `sha256` of its document.

See the [size limit and the kinds of files](https://duale.ai/en/docs/libraries/limits#what-one-file-can-be) that Duale AI reads.

## Open a Task again

The Task ID is enough, in any process that uses the same Agent. Here, an earlier `ask()` had this `taskId`:

```ts
const task = sdk.openTask("order-1042-supplier", { result: Decision });
console.log(await task.result({ signal: AbortSignal.timeout(60_000) }));
```

| Call                               | What it does                                                                                                                                                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task.result({ signal })`          | Waits for the end of the Task and gives its result. `signal` ends the wait, never the Task                                                                                                                                                                     |
| `task.status({ signal })`          | Gives the status of the Task now, such as `running`. `null` when nothing is recorded                                                                                                                                                                           |
| `task.llmCost({ signal })`         | Estimates what your model providers charge for the Task. `null` when nothing is recorded, or when the Task was refused                                                                                                                                         |
| `task.next("And for 50 chairs?")`  | Starts a new Task that continues this one, even after a failure, unless this one was refused before it started. It takes the options of `ask()`, and by default keeps the `result`, `streaming`, and `routing` of this one, never its `deadline` or `priority` |
| `task.stop("Wrong supplier list")` | Asks Duale AI to end the Task. `result()` throws `TaskStoppedError` when it stopped                                                                                                                                                                            |

Save each result that you need for longer than 30 days. After that, or with a wrong ID, `result()` waits without an error, until `signal` ends the wait.

## See the status and the LLM cost of a Task

To see the status of a Task without waiting for its end, for example on a page of your own, call `status()`:

```ts
const outcome = await sdk.openTask("order-1042-supplier").status({ signal: AbortSignal.timeout(5_000) });
if (outcome === null) {
  console.log("Nothing is recorded"); // Just sent, waiting to start, a wrong ID, or more than a year old
} else if (outcome.status === "failed") {
  console.log(`Failed: ${outcome.errorCode}`);
} else {
  console.log(outcome.status); // Such as "running" or "completed"
}
```

When Duale AI does not answer in time, this throws an error whose `name` is `TimeoutError`: make the call again.

The Task is over when its status is `completed`, `failed`, `stopped`, or `outcome_not_recorded`.

`llmCost()` estimates what your model providers charge for a Task:

```ts
const cost = await sdk.openTask("order-1042-supplier").llmCost({ signal: AbortSignal.timeout(5_000) });
if (cost !== null) console.log(cost.byCurrency); // Such as { USD: 0.624213 }
```

The amount follows the [prices that your administrator set](https://duale.ai/en/docs/model-routing/plan-deployment#create-a-disabled-evaluation-route) for each model, and is not what Duale AI charges. A model call made before the model has its prices adds nothing. So an empty `byCurrency` means that the cost is unknown, not zero.

To act as soon as a Task ends, wait for `result()`: for some seconds after it returned, both calls can still give `null`, and `status()` can say `running`. The amount can then grow while the Agent's memory learns from the Task, usually within minutes. So read it again before you store or invoice it. The reference explains [each status](https://duale.ai/en/docs/sdk/reference#status) and [what the cost covers](https://duale.ai/en/docs/sdk/reference#llm-cost).

## Retry without a second Task

Choose the Task ID yourself, from what the Task is for:

```ts
const task = await sdk.ask("Draft a reply to the late delivery of order 1042.", { taskId: "order-1042-late-reply" });
```

For 30 days, the same Task ID gives back the first Task and never starts a second one, even when the request has changed. So a new question takes a new ID, and after a crash or a lost connection, send the same request again. While you still write the objective, leave `taskId` out, or yesterday's answer comes back.

A Task ID has 10 to 128 letters, digits, `_`, or `-`.

A failed Task never runs again, so a new try needs a new ID. Put the number of the try in it, such as `order-1042-late-reply-2`. For many Tasks at once, wait for them with `Promise.allSettled()`, so that one failure loses no other result. [Retry safely](https://duale.ai/en/docs/sdk/concepts#choose-the-task-id-to-retry-safely) shows both.

## Let a Task call your functions

Save your functions as `tools.mts`. Each one becomes a Tool, which a Task can call:

```ts
import type { DualeAISDK } from "dualeai";
import { z } from "zod";

const stock = new Map([["chair-01", 8]]);

export function declareTools(sdk: DualeAISDK): void {
  sdk.tool(
    {
      name: "lookup_stock",
      description: "Return the units available for one product.",
      inputSchema: z.object({ sku: z.string().describe("Product code, such as chair-01") }),
      timeoutMs: 30_000,
    },
    ({ sku }) => ({ sku, available: stock.get(sku) ?? 0 }),
  );
}
```

Declare them before you call `ask()`:

```ts
import { declareTools } from "./tools.mts";

declareTools(sdk);
const task = await sdk.ask("Can we ship 12 units of chair-01 today?");
console.log(await task.result());
await sdk.close();
```

The answer says that only 8 units are left.

Your process is now an [SDK Tool Host](https://duale.ai/en/docs/sdk/tools), or host: a running process that provides SDK Tools. With `ask()` alone, it answers only the Tasks that it started, so keep it running until they end. If it stops, start it again, and retry with the same Task ID: the calls wait for about 4 minutes at most.

**Use an Agent that only your tests use.** Every Task of an Agent sees the Tools of all its hosts, so a laptop beside your production would mix test data with real calls.

- **`name`**: the model reads another one, made from yours. An objective can still say "Use `lookup_stock`".
- **`description`** says what the function does and when to call it, for the model.
- **`inputSchema`** checks what the model sends before your function runs.
- **`timeoutMs`** says how long the Task waits for the answer, the wait for a host included: one hour at most. After it, the [`signal`](#know-who-asks) of the call aborts. A function that ignores it goes on, and still counts among the calls that run at once.

### Know who asks

Take the second argument when the function acts for a person, or changes something. The model neither sees it nor chooses what it holds. Here, `customerOf`, `hasOrdered`, and `payOnce` are your own functions, and [Check who asks](https://duale.ai/en/docs/sdk/serve-tools#check-who-asks) shows the first:

```ts
sdk.tool(
  {
    name: "refund_order",
    description: "Refund one order of the person who asks.",
    inputSchema: z.object({ orderId: z.string() }),
    timeoutMs: 30_000,
  },
  async ({ orderId }, context) => {
    const customer = await customerOf(context);
    if (customer === null || !(await hasOrdered(customer, orderId))) {
      return "Refused: this person did not place this order.";
    }
    await payOnce(`refund-${orderId}`, orderId);
    return `Order ${orderId} is refunded.`;
  },
);
```

- **`context.startedBy.id`** says who started the Task. When your code calls `ask()`, it is the account of your token, `service_account:…`, never the visitor of your website. For a person signed in to Duale AI, it is `user:…`. Your function decides what each may read or change.
- **`context.taskId`** names the Task, and leads to the visitor: choose the Task ID, save the visitor under it before you call `ask()` or `next()`, and look it up in the function. This protects your records, not [what the Agent learned](#show-a-task-in-a-web-page) in another visitor's Task.
- **`context.signal`** aborts when nobody waits for the answer any more, and `context.remainingMs()` says how long somebody still does, to limit a query to your database.

**[Make each change once](https://duale.ai/en/docs/sdk/serve-tools#make-each-change-once).** A call can run twice, such as when its first host crashes, and the model can ask again under another `context.toolCallId`. So the key of a change is its name in your own records, such as `refund-1042`, never this ID alone. For a thing without a name, build the key from the Task ID and what is ordered: another Task then orders again.

### Return a refusal, throw a fault

The function returns text, a value that JSON can hold, or nothing. For anything else, such as a `Map`, a `bigint`, or binary data, the model reads an error. A result has a [size limit](https://duale.ai/en/docs/tools/limits#return-sdk-tool-results).

- **A refusal is an answer: return it,** such as `"Only 4 units are left."` The model reads it, and your log shows no failure.
- **A fault is an error: throw it.** The model reads the name and the message of the error, so keep secrets out of both. `{ cause: error }` keeps the real cause for the [log](#configure-the-sdk) alone.
- **For a fault of this host alone,** such as a lost connection to your database, `throw new TryAnotherHost("No database")`, imported from `dualeai`, only before the function changes anything. The model reads nothing, and the call goes to another host, or comes back to this one after 5 seconds.

### Serve every Task

`serveTools()` opens your functions to every Task of the Agent, whoever started it. Several hosts share the calls, and when one stops, another takes its calls. Save this host as `host.mts`, beside `tools.mts`:

```ts
import { createSdk } from "dualeai";
import { declareTools } from "./tools.mts";

const sdk = createSdk({ maxConcurrentTools: 10 });
declareTools(sdk);
await sdk.serveTools(); // Until SIGTERM or Ctrl+C
process.exit();
```

Run it with `node host.mts`. It logs a line with `Serving`, then a line for each call.

- **When it stops,** the host takes no new call, and the functions that run have 8 seconds to finish. So allow at least 15 seconds between the signal and the end of the process: Docker gives 10 by default.
- **When it loses the connection,** it connects again by itself, however long the outage lasts.
- **When `serveTools()` throws,** let your platform start the process again. A refused token, or a [key of your endpoint](#configure-the-sdk) that the SDK cannot use, makes it throw at each start: set an alert on this error.

[Serve Tools to every Task](https://duale.ai/en/docs/sdk/serve-tools) goes on to production: an account that can only host, your platform, and what to watch.

When your process ends after each request, as on Workers or Lambda, put your functions in an [MCP server](https://duale.ai/en/docs/tools/mcp-connections) instead. It is not told who asks, so let it give only what every user may read.

### Hand work over from another agent

An agent that you built with another framework can delegate long work: give it this function as one of its tools. When the person leaves, your framework aborts the `signal`, and the Task stops with it:

```ts
async function research(request: string, signal: AbortSignal): Promise<string> {
  const task = await sdk.ask(request);
  try {
    return await task.result({ signal });
  } catch (error) {
    if (signal.aborted) await task.stop("The person left.");
    throw error;
  }
}
```

## Keep documents in a Library

A Library is a collection of documents that the Tasks of your Agent can search. The service account supplied with an Agent uses the Libraries under `agent/<ID of the Agent>/`, and no other. Here, the ID of the Agent is `purchasing`:

```ts
import { fromPath } from "dualeai";

const library = await sdk.libraries.create({ path: "agent/purchasing/contracts" });
const receipts = await sdk.libraries.upload(library.id, [fromPath("2026.pdf", "Contract with Supplier B")]);
for (const { documentId } of receipts) {
  const { filename, status, failure } = await sdk.libraries.waitForDocument(library.id, documentId);
  console.log(filename, status, failure?.detail ?? "");
}
```

`create()` gives back the Library that has this path when there is one. But a file sent again with `upload()` becomes a second document, so after a `LibraryUploadError`, send only those that are not in its `completedReceipts`.

For another path, or to delete documents, which takes the [permission](https://duale.ai/en/docs/sdk/reference#library-actions) `library:delete`, make a second SDK with the token of [another service account](https://duale.ai/en/docs/identity/service-accounts#create-a-service-account).

`sdk.libraries` also has `list()`, `get()`, `update()`, `listDocuments()`, `getDocument()`, and `deleteDocument()`. In `update()`, `tags` replaces all the tags, and a new `path` changes who can access the Library. Only a person can delete a whole Library.

## Test without a network

With `createMockSdk()`, your function plays the Agent: it returns what the Agent writes, before your schema reads it. Save this as `supplier.test.mts`, and run `node --test`:

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { TaskFailedError, type DualeAISDK } from "dualeai";
import { createMockSdk } from "dualeai/testing";
import { z } from "zod";

const Decision = z.object({ supplier: z.string(), reason: z.string() });

async function chooseSupplier(sdk: DualeAISDK, offers: string) {
  const task = await sdk.ask(`Recommend one supplier:\n${offers}`, { result: Decision });
  return (await task.result()).supplier;
}

test("gives the supplier of the decision", async () => {
  const sdk = createMockSdk(() => ({ supplier: "B", reason: "It delivers in time." }));
  assert.equal(await chooseSupplier(sdk, "A: 6 weeks\nB: 2 weeks"), "B");
});

test("fails when the wallet is empty", async () => {
  const sdk = createMockSdk((task) => task.fail("BILLING_LIMIT_EXCEEDED"));
  await assert.rejects(chooseSupplier(sdk, "A: 6 weeks"), TaskFailedError);
});
```

To test one Tool, call it without an Agent. This test goes beside your [`tools.mts`](#let-a-task-call-your-functions):

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMockSdk } from "dualeai/testing";
import { declareTools } from "./tools.mts";

test("gives the units of a product", async () => {
  const sdk = createMockSdk();
  declareTools(sdk);
  const stock = await sdk.callTool("lookup_stock", { sku: "chair-01" });
  assert.deepEqual(stock, { sku: "chair-01", available: 8 });
});
```

`callTool()` gives what the model reads: text, an object, or `{ result: … }` around another value, such as a list. When your function fails, it throws an `Error` with the text that the model reads.

To test [who asks](#know-who-asks), save a visitor as your website does. This test goes in the same file, with `refund_order` in `declareTools()` too:

```ts
test("refunds the order of the visitor", async () => {
  const sdk = createMockSdk();
  declareTools(sdk);
  await saveOwner("visit-1042", "ana");
  const visit = { taskId: "visit-1042", startedBy: { id: "service_account:web-shop" } };
  assert.equal(await sdk.callTool("refund_order", { orderId: "1042" }, visit), "Order 1042 is refunded.");
});
```

Without these options, the Task has a new ID, and `service_account:mock-account` started it.

Your Tools and your Zod checks really run. The function that plays the Agent can [call your Tools, write live text, or lose the connection](https://duale.ai/en/docs/sdk/reference#test-without-a-network).

In the mock, `status()` and `llmCost()` change at once. Test the other answers too: `null`, with an ID that no request used, and `running`, read before your function returns. To give a Task a cost, the function calls `task.addLlmCost("USD", 0.42)`.

So that no test starts a live Task, write `delete process.env.DUALEAI_TOKEN;` at the top of each test file.

## Handle a failure

When the connection drops, or too many requests leave at once, the SDK waits and tries again, within these [limits](https://duale.ai/en/docs/sdk/limits#watch-a-task-and-recover-from-failures). A failed Task throws only in `result()` and `streamText()`.

Each error of Duale AI is a `DualeAIError`, with these fields:

- `code`: Duale AI's word for the failure
- `retryable`: `true` when a later try can succeed. For a `TaskFailedError`, that try needs a new Task ID
- `taskId`: the Task, when there is one
- `traceId`: what our [support](https://duale.ai/en/legal/contact#contacts) needs to find the failure
- `problemDetails`: the answer of Duale AI behind the error, when there is one

| Error                    | What happened                                                                                                                                  | What to do                                                                                                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TaskFailedError`        | The Task failed, and `code` says why, such as `BILLING_LIMIT_EXCEEDED` when the wallet was empty before the start                              | Use a new Task ID, or `next()` if it had started. Reload an empty wallet first                                                                                                                   |
| `TaskStoppedError`       | Someone stopped the Task: `cause` is `stop_request`. Or the wallet ran out during the work: `cause` is `wallet_empty`                          | Continue the work with `next()`. After `wallet_empty`, reload the wallet first                                                                                                                   |
| `ResultValidationError`  | The result does not match your schema                                                                                                          | Read where in `issues`, and the result itself in `result`                                                                                                                                        |
| `LibraryUploadError`     | A file could not be opened, sent, or read. No Task started                                                                                     | When `retryable`, send the same `ask()` again, with `error.taskId`. Otherwise, correct what the message names                                                                                    |
| `BusinessError`          | Duale AI refused the request                                                                                                                   | Correct the fields that `problemDetails.errors` names. For `NOT_FOUND`, check the ID                                                                                                             |
| `DualeAIAuthError`       | The token or a permission is refused                                                                                                           | Check that `DUALEAI_AGENT_ID` names your Agent. Then ask your administrator for a new token, or for a service account with the [permission](https://duale.ai/en/docs/sdk/reference#task-actions) |
| `DualeAIConnectionError` | No usable answer came. The Task can still be running                                                                                           | Make the same call again, with `error.taskId` for `ask()` and `next()`. When not `retryable`, first correct what the message names, such as the clock of the machine                             |
| `ConfigurationError`     | A setting is missing or refused, such as the token. Or the SDK cannot use the key of your endpoint. Or your process cannot serve its functions | Do what the message names: correct a setting, install another version, or replace the token. The SDK never retries this error                                                                    |

A wrong option or value that the SDK can check throws a `TypeError` before anything is sent. Duale AI checks the rest, and refuses it with a `BusinessError`. The [error reference](https://duale.ai/en/docs/sdk/errors#task-outcomes) explains each code.

## Configure the SDK

| Option of `createSdk()` | Environment variable         | Default                                                                                                                                               |
| ----------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `token`                 | `DUALEAI_TOKEN`              | None: the SDK needs one                                                                                                                               |
| `agentId`               | `DUALEAI_AGENT_ID`           | The ID of the token's service account, right only for the one supplied with an Agent                                                                  |
| `endpoint`              | `DUALEAI_ENDPOINT`           | Duale AI's own address. Set it when your administrator gives you another one                                                                          |
| `trustedRootsFile`      | `DUALEAI_TRUSTED_ROOTS_FILE` | Duale AI's own roots. When Duale AI runs in your own infrastructure, set it to the path of the root public key file that your administrator gives you |
| `maxConcurrentTools`    |                              | 100 calls of your functions at once. Lower it to what your database can take                                                                          |
| `logger`                |                              | `console`, for warnings and errors. While `serveTools()` runs, also for each call that it answers                                                     |

- The first call, not `createSdk()`, reads the environment and connects, so a build needs no token.
- An explicit `token: undefined` or `agentId: undefined` is refused at the first call. So when each of your customers has a token, a missing one never falls back to yours.
- `trustedRootsFile` replaces Duale AI's own roots, so the SDK then works only with the deployment in your own infrastructure that the file comes from. Set `endpoint` to its address too: otherwise the first call is refused, so that your token never goes to Duale AI's own address. The SDK reads the file from its path at the first call, which works where [Where it runs](#where-it-runs) says "From a path": on Node, Bun, and AWS Lambda.
- When none of the roots that the SDK trusts signed the key that your endpoint gives, the call throws a `ConfigurationError` before your request leaves, and the SDK never retries it. Its message lists the fingerprints (`sha256:…`) of these roots: compare them with those that the administrator of the deployment gives you with the file. If something on the way, such as a proxy, replaced the key, it might have seen your service token: [replace the token](https://duale.ai/en/docs/identity/service-accounts#revoke-a-token-or-contain-a-leak). [Connect to Duale AI in your own infrastructure](https://duale.ai/en/docs/sdk/configuration#connect-to-duale-ai-in-your-own-infrastructure) says what the file holds.
- One SDK works for one Agent. For several, make an SDK for each. They can share a token whose service account has the permissions on all of them.
- To replace a token without an interruption, [issue the new one before you revoke the old one](https://duale.ai/en/docs/identity/service-accounts#rotate-a-token-without-an-interruption).
- Your process opens every connection, to these [destinations](https://duale.ai/en/docs/sdk/configuration#allow-outbound-destinations).
- Behind a company proxy, the SDK follows `HTTPS_PROXY` and `NO_PROXY`, on Node with `NODE_USE_ENV_PROXY=1`. When the proxy inspects TLS, [trust its certificate with `NODE_EXTRA_CA_CERTS`, and let the WebSocket connection pass](https://duale.ai/en/docs/sdk/configuration#allow-outbound-destinations).
- Without `serveTools()`, call `await sdk.close()` before a process with functions stops, such as [a web server](https://duale.ai/en/docs/sdk/web-page#submit-the-task-and-pass-it-on). Functions that still run get 20 seconds to finish, so allow at least 25, more than Docker's default.

## Where it runs

| Place                                                                | Support                          | Files                      | Your own functions                    |
| -------------------------------------------------------------------- | -------------------------------- | -------------------------- | ------------------------------------- |
| Node 24 and 26, Bun 1.4 and 1.5                                      | Tested before each release       | From a path or from memory | Yes                                   |
| Cloudflare Workers, with a compatibility date of 2024-11-11 or later | Designed for it, and supported   | From memory                | In an [MCP server](#serve-every-task) |
| AWS Lambda and similar platforms                                     | Designed for them, and supported | From a path or from memory | In an [MCP server](#serve-every-task) |

- On Workers, give the settings yourself: `createSdk({ token: env.DUALEAI_TOKEN, agentId: env.DUALEAI_AGENT_ID })`.
- When your process ends after each request, wait for `ask()` before you answer. With files, call it in a background job, such as a queue. To get the result later, call `status()` from a scheduled job, then `result()` after the Task is over.

## Versions

Pin the version that you test with. Before 1.0, a minor version can break your code, and the [release notes](https://github.com/dualeai/dualeai-javascript/releases) say what to change. Only the latest version gets security fixes.

To give a coding assistant this page, for your version, add a line to your `AGENTS.md`:

```markdown
Before you write code with `dualeai`, read `node_modules/dualeai/README.md`.
```

## Project links

- [Examples](https://github.com/dualeai/dualeai-javascript/tree/main/examples): the main uses of the SDK, ready to run
- [Documentation](https://duale.ai/en/docs/sdk)
- [Data protection](https://duale.ai/en/docs/security/data-protection): where your data goes, and what is kept
- [Python SDK](https://github.com/dualeai/dualeai-python)
- [Issues](https://github.com/dualeai/dualeai-javascript/issues)
- [Support](https://duale.ai/en/legal/contact#contacts)
- [Contributing](https://github.com/dualeai/dualeai-javascript/blob/main/CONTRIBUTING.md)
- [Security policy](https://github.com/dualeai/dualeai-javascript/security/policy): report a vulnerability privately
- [Apache-2.0 license](https://github.com/dualeai/dualeai-javascript/blob/main/LICENSE)
