# Duale AI JavaScript SDK

[Duale AI](https://duale.ai) lets companies delegate work to AI. With `dualeai`, you delegate a Task from JavaScript or TypeScript in one call, and get back a result that is checked against your schema and has its type.

A Task is one request, with its own ID, instructions, deadline, and result. An Agent of Duale AI does the work:

- **The Agent comes ready to work.** Every Task can search the web, run code, read your documents, split its work, and use what earlier Tasks taught the Agent. A safety check reads each action before it runs, and its result before the Agent does.
- **You name no model.** Say how much accuracy, speed, and cost matter. Duale AI chooses among the models that your administrator enabled, from any maker, and tries another one when a model fails. For each Task, `llmCost()` estimates what your model providers charge.
- **The work outlives your process.** After a restart, the Task ID is enough to check, read, stop, or continue the Task. For 30 days, a retry with the same ID never starts it twice.
- **Your functions stay where they are.** A Task calls them in your own process, which keeps its keys and needs no public address.
- **Your data is protected with nothing to set.** Requests and results are [encrypted end to end](https://duale.ai/en/docs/security/end-to-end-encryption) between the SDK and Duale AI, on top of HTTPS. What Duale AI stores stays [encrypted in the European Union, or on your servers](https://duale.ai/en/product/security), and trains no model.

**Start:** [Before you begin](#before-you-begin) · [Install](#install) · [Run a first Task](#run-a-first-task)

**Build:** [Result](#choose-the-form-of-the-result) · [Deadline, priority, and routing](#say-what-matters-for-a-task) · [Live text](#show-the-text-while-it-is-written) · [Web page](#show-a-task-in-a-web-page) · [Files](#send-files) · [Open, continue, or stop a Task](#open-a-task-again) · [Status and LLM cost](#see-the-status-and-the-llm-cost-of-a-task) · [Safe retry](#retry-without-a-second-task) · [Your functions](#let-a-task-call-your-functions) · [Libraries](#keep-documents-in-a-library) · [Tests](#test-without-a-network)

**Operate:** [Errors](#handle-a-failure) · [Configuration](#configure-the-sdk) · [Runtimes](#where-it-runs) · [Project links](#project-links)

## Before you begin

You need Node 24 or 26, or Bun 1.4 or 1.5, with `import` or `require()`. The SDK also runs on [Workers and Lambda](#where-it-runs).

If your company is new to Duale AI, start at [duale.ai](https://duale.ai). Then ask your administrator for these before your first live Task:

- **An Agent, with its ID.** The Agent holds the permissions of its Tasks, the Tools, and the memory. It has no prompt: each request holds the instructions. The documentation calls it an Agent Identity, and shows how to [create one](https://duale.ai/en/docs/identity/credentials-and-lifecycle#create-an-agent-identity-without-changing-its-identifier-later).
- **A service token, which signs the SDK in.** Ask for a token of the service account supplied with your Agent: it works with this Agent alone.
- **At least one enabled model**, in your organization's [model pool](https://duale.ai/en/docs/model-routing/plan-deployment). Its provider bills the model calls to your organization's own account.
- **Money in your organization's prepaid wallet** at Duale AI, which pays for the time of each Task.

Until then, [`createMockSdk()`](#test-without-a-network) plays the Agent, so you can write and test without a token.

## Install

```bash
npm install dualeai zod
export DUALEAI_TOKEN=dualeai_your_token_here
export DUALEAI_AGENT_ID=your-agent-id
```

The first example describes its result with Zod. The SDK takes [other schemas](#choose-the-form-of-the-result) too.

## Run a first Task

This example runs a live Task, which costs its time and its model calls. Save it as `quickstart.mts`:

```ts
import { createSdk } from "dualeai";
import { z } from "zod";

const Decision = z.object({ supplier: z.string(), reason: z.string() });

const sdk = createSdk();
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

Run it with `node quickstart.mts` or `bun quickstart.mts`. It prints the Task ID, then the decision, for example:

```text
3f6c2a1e-8b4d-4c7a-9e15-2d8b0f6a4c93
Supplier B: It is the only one that delivers within 4 weeks.
```

- `ask()` resolves when Duale AI has accepted the Task. From then on, your process can end without losing it.
- `result()` waits for the end of the Task, then gives the result, checked against `Decision` and with its type.

The other examples use the `sdk`, `z`, and `Decision` of this one.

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

JSON has no date, so a schema that holds one is refused before anything is sent. Ask for text instead, with `z.iso.date()`.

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
- **`routing`** says what weighs more in the choice of a model, from 0 to 1. The numbers are [preferences, not percentages](https://duale.ai/en/docs/model-routing/contract-and-limits#set-preferences-inside-the-pool), and each one that you leave out has a default. To name the kind of work, such as `requiredCapabilities: ["legal"]`, see [task capabilities](https://duale.ai/en/docs/model-routing/task-capabilities).

The instructions hold 100,000 characters at most. Longer material goes in [`files`](#send-files).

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

`done` comes last. It carries only the status: `completed`, `stopped`, or `failed`. To send a checked result to the page, open the Task with its schema: `sdk.openTask(taskId, { result: Decision })`. The page then gets no text: one message carries the whole result as JSON, before `done`.

**Behind your page, a visitor can reach all that the Agent can read**, its earlier Tasks and files included. So your server:

- uses one Agent, with `createSdk({ token, agentId })`, for each group of people who can share their work;
- builds the Task ID itself;
- checks who owns a Task before it opens it.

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
- When you send the same request again, with the same Task ID, a file that arrived is not sent twice. The SDK recognizes it by the tag `sha256`, which you see on each document of the Task.

See the [size limit and the kinds of files](https://duale.ai/en/docs/libraries/limits#what-one-file-can-be) that Duale AI reads.

## Open a Task again

The Task ID is enough, in any process that uses the same Agent:

```ts
const task = sdk.openTask("order-1042-supplier", { result: Decision });
console.log(await task.result({ signal: AbortSignal.timeout(60_000) }));
```

| Call                               | What it does                                                                                                                                                                                                                                                                                             |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task.result({ signal })`          | Waits for the end of the Task and gives its result. `signal` ends the wait, never the Task                                                                                                                                                                                                               |
| `task.status({ signal })`          | Gives the status of the Task now, such as `running`. `null` when nothing is recorded                                                                                                                                                                                                                     |
| `task.llmCost({ signal })`         | Estimates what your model providers charge for the Task. `null` when nothing is recorded, or when the Task was refused                                                                                                                                                                                   |
| `task.next("And for 50 chairs?")`  | Starts a new Task that continues this one from the work done so far, even after a failure, unless the Task was refused before it started. It takes the options of `ask()`. Unless you give others, it keeps the `result`, `streaming`, and `routing` of this one, but never its `deadline` or `priority` |
| `task.stop("Wrong supplier list")` | Asks Duale AI to end the Task. `result()` throws `TaskStoppedError` when it stopped                                                                                                                                                                                                                      |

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

For 30 days, the same Task ID gives back the first Task and never starts a second one, even when the request has changed. So a new question takes a new ID, and after a crash or a lost connection, send the same request again. A Task ID has 10 to 128 letters, digits, `_`, or `-`.

## Let a Task call your functions

Declare a function as a Tool before you call `ask()`, and the Tasks of this SDK can call it. Your process is then an [SDK Tool Host](https://duale.ai/en/docs/sdk/tools): it offers the Tools, and answers their calls until the Task ends.

**Use one Agent for each set of Tools, in each environment.** Every Task of an Agent sees all its Tools, and the last SDK Tool Host to offer some replaces those of the others. So your laptop could replace the Tools of production. For the same reason, work that must only read needs an Agent whose Tools change nothing.

```ts
const stock = new Map([["chair-01", 8]]);

sdk.tool(
  {
    name: "lookup_stock",
    description: "Return the units available for one product.",
    inputSchema: z.object({ sku: z.string().describe("Product code, such as chair-01") }),
    timeoutMs: 5_000,
  },
  ({ sku }) => ({ sku, available: stock.get(sku) ?? 0 }),
);

const task = await sdk.ask("Can we ship 12 units of chair-01 today?");
console.log(await task.result());
await sdk.close();
```

The SDK checks what the model sends against `inputSchema` before it calls your function. The second argument of the function holds:

- **`signal`** aborts after `timeoutMs`, which is one hour at most. A function that ignores it goes on, but the Task no longer waits for it.
- **`taskId`** says whose request the call serves. Use it to find the person, never an ID that the model sends.
- **`toolCallId`** names the call. A call can come twice, and the model can ask again under a new `toolCallId`. So when a function changes something, give the change its own key, such as `refund-1042`, and make it only once.

The function returns text, a value that JSON can hold, or nothing. For anything else, such as a `Map`, a `bigint`, or binary data, the model reads an error. When the function throws, the model reads the name and the message of the error, so keep secrets out of both. The [`logger`](#configure-the-sdk) gets the whole error.

Only the process that delegated a Task answers its calls, so keep it running until the Task ends. If it stops, any process with the same functions can send the same request, with the same Task ID, and then answers the calls that are still within their time limit. A Task that you open with `openTask()` calls no function.

On a host that lives for one request, such as Workers or Lambda, put your functions in an [MCP server](https://duale.ai/en/docs/tools/mcp-connections) instead. It is not told who asks, so let it give only what every user may read.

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

For another path, or to delete documents, make a second SDK with the token of [another service account](https://duale.ai/en/docs/identity/service-accounts#create-a-service-account).

`sdk.libraries` also has `list()`, `get()`, `update()`, `listDocuments()`, `getDocument()`, and `deleteDocument()`. In `update()`, `tags` replaces all the tags. To delete a document, your service account needs the [permission](https://duale.ai/en/docs/sdk/reference#library-actions) `library:delete`. Only a person can delete a whole Library: a service token is refused.

## Test without a network

`createMockSdk()` needs no token. Your function plays the Agent: it returns what the Agent writes, before your schema reads it.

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

The function can also call your Tools with `task.callTool()`, write live text with `task.write()`, and give the Task a cost with `task.addLlmCost("USD", 0.42)`. An error of your own that it throws comes out of `result()` as it is. For a failure of Duale AI, use `task.fail()`, `task.stop()`, or `task.disconnect()`.

Your Tools and the check of the schema really run. When your function returns a wrong type or field, `result()` throws a `ResultValidationError`, as it does for an Agent. A plain JSON Schema is checked by Duale AI alone, so not here.

In the mock, `status()` and `llmCost()` change at once. Test the other answers too: `null`, with an ID that no request used, and `running`, read before your function returns.

With Jest, use the `node` test environment and set `NODE_OPTIONS=--experimental-vm-modules`.

## Handle a failure

When the connection drops, or too many requests leave at once, the SDK waits and tries again. A failed Task throws only in `result()` and `streamText()`: if you call neither, nothing throws.

Each error of Duale AI is a `DualeAIError`, with these fields:

- `code`: Duale AI's word for the failure
- `retryable`: `true` when a later try can succeed. For a `TaskFailedError`, that try needs a new Task ID
- `taskId`: the Task, when there is one
- `traceId`: what our [support](https://duale.ai/en/legal/contact#contacts) needs to find the failure

| Error                    | What happened                                                                                                                                                                   | What to do                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TaskFailedError`        | The Task failed, and `code` says why, such as `BILLING_LIMIT_EXCEEDED` when the wallet was empty before the start                                                               | A failed Task never runs again. Use a new Task ID, or continue it with `next()` unless it was refused before it started. Reload an empty wallet first                                            |
| `TaskStoppedError`       | Someone stopped the Task: `cause` is `stop_request`. Or the wallet ran out during the work: `cause` is `wallet_empty`                                                           | Continue the work with `next()`. After `wallet_empty`, reload the wallet first                                                                                                                   |
| `ResultValidationError`  | The result does not match your schema                                                                                                                                           | Read where in `issues`, and the result itself in `result`                                                                                                                                        |
| `LibraryUploadError`     | A file could not be opened, sent, or read. No Task started                                                                                                                      | When `retryable`, send the same `ask()` again, with `error.taskId`, or upload the files that `completedReceipts` lacks. Otherwise, correct what the message names                                |
| `BusinessError`          | Duale AI refused the request                                                                                                                                                    | Correct the fields that `problemDetails.errors` names. For `NOT_FOUND`, check the ID                                                                                                             |
| `DualeAIAuthError`       | The token or a permission is refused                                                                                                                                            | Check that `DUALEAI_AGENT_ID` names your Agent. Then ask your administrator for a new token, or for a service account with the [permission](https://duale.ai/en/docs/sdk/reference#task-actions) |
| `DualeAIConnectionError` | No usable answer came. The Task can still be running                                                                                                                            | Make the same call again, with `error.taskId` for `ask()` and `next()`. When not `retryable`, first correct what the message names, such as the clock of the machine                             |
| `ConfigurationError`     | A setting is missing or refused, such as the token, or the SDK cannot use the key that your endpoint gives: none of the trusted roots signed it, or this version cannot read it | Do what the message names: correct a setting, install another version, or replace the token. The SDK never retries this error                                                                    |

A misspelled option, or a value that the SDK can check, throws a `TypeError` that says what to correct, before anything is sent. Duale AI checks the rest and refuses it with a `BusinessError`. The [error reference](https://duale.ai/en/docs/sdk/errors#task-outcomes) explains each code.

## Configure the SDK

| Option of `createSdk()` | Environment variable         | Default                                                                                                                                               |
| ----------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `token`                 | `DUALEAI_TOKEN`              | None: the SDK needs one                                                                                                                               |
| `agentId`               | `DUALEAI_AGENT_ID`           | The ID of the token's service account, right only for the one supplied with an Agent                                                                  |
| `endpoint`              | `DUALEAI_ENDPOINT`           | Duale AI's own address. Set it when your administrator gives you another one                                                                          |
| `trustedRootsFile`      | `DUALEAI_TRUSTED_ROOTS_FILE` | Duale AI's own roots. When Duale AI runs in your own infrastructure, set it to the path of the root public key file that your administrator gives you |
| `logger`                |                              | `console`, for warnings and errors                                                                                                                    |

- `createSdk()` opens no connection. The first call reads the environment and connects, so a build needs no token.
- `createSdk({ token: undefined })` is refused at the first call, even when `DUALEAI_TOKEN` is set. So when each of your customers has a token, a missing one never falls back to yours. `agentId: undefined` is refused in the same way.
- `trustedRootsFile` replaces Duale AI's own roots, so the SDK then works only with the deployment in your own infrastructure that the file comes from. Set `endpoint` to its address too: otherwise the first call is refused, so that your token never goes to Duale AI's own address. The SDK reads the file from its path at the first call, which works where [Where it runs](#where-it-runs) says "From a path": on Node, Bun, and AWS Lambda.
- When none of the roots that the SDK trusts signed the key that your endpoint gives, the call throws a `ConfigurationError` before your request leaves, and the SDK never retries it. Its message lists the fingerprints (`sha256:…`) of these roots: compare them with those that the administrator of the deployment gives you with the file. If something on the way, such as a proxy, replaced the key, it might have seen your service token: [replace the token](https://duale.ai/en/docs/identity/service-accounts#rotate-a-token-without-an-interruption). [Connect to Duale AI in your own infrastructure](https://duale.ai/en/docs/sdk/configuration#connect-to-duale-ai-in-your-own-infrastructure) says what the file holds.
- One SDK works for one Agent. For several Agents, make an SDK for each. They can share a token whose service account has the permissions on all of them.
- To replace a token without an interruption, [issue the new one before you revoke the old one](https://duale.ai/en/docs/identity/service-accounts#rotate-a-token-without-an-interruption).
- Your process opens every connection. Allow HTTPS to the endpoint and, when you send files, to Duale AI's file storage. Behind a company proxy, Node needs `NODE_USE_ENV_PROXY=1` beside `HTTPS_PROXY`.
- Before an SDK Tool Host stops, `await sdk.close()` gives the running calls 30 seconds to finish. It stops no Task.

## Where it runs

| Place                                                                | Support                          | Files                      | Your own functions                                  |
| -------------------------------------------------------------------- | -------------------------------- | -------------------------- | --------------------------------------------------- |
| Node 24 and 26, Bun 1.4 and 1.5                                      | Tested before each release       | From a path or from memory | Yes                                                 |
| Cloudflare Workers, with a compatibility date of 2024-11-11 or later | Designed for it, and supported   | From memory                | In an [MCP server](#let-a-task-call-your-functions) |
| AWS Lambda and similar hosts                                         | Designed for them, and supported | From a path or from memory | In an [MCP server](#let-a-task-call-your-functions) |

- On Workers, give the settings yourself: `createSdk({ token: env.DUALEAI_TOKEN, agentId: env.DUALEAI_AGENT_ID })`.
- On a host that lives for one request, wait for `ask()` before you answer. With files, `ask()` can take minutes: call it in a background job, such as a queue. To get the result later, call `status()` from a scheduled job, then `result()` after the Task is over.

Pin the version that you test with, and follow the [release notes](https://github.com/dualeai/dualeai-javascript/releases): only the latest version gets security fixes.

## Project links

- [Examples](https://github.com/dualeai/dualeai-javascript/tree/main/examples): the main uses of the SDK, ready to run
- [Documentation](https://duale.ai/en/docs/sdk): concepts, limits, and permissions
- [Data protection](https://duale.ai/en/docs/security/data-protection): where your data goes, and what is kept
- [Python SDK](https://github.com/dualeai/dualeai-python)
- [Issues](https://github.com/dualeai/dualeai-javascript/issues)
- [Support](https://duale.ai/en/legal/contact#contacts): help with your account and Duale AI
- [Contributing](https://github.com/dualeai/dualeai-javascript/blob/main/CONTRIBUTING.md)
- [Security policy](https://github.com/dualeai/dualeai-javascript/security/policy): report a suspected vulnerability privately
- [Apache-2.0 license](https://github.com/dualeai/dualeai-javascript/blob/main/LICENSE)
