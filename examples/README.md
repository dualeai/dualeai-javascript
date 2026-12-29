# Examples of the Duale AI JavaScript SDK

Before you run an example, get what [Before you begin](../README.md#before-you-begin) lists.

## Set up the examples

```bash
git clone https://github.com/dualeai/dualeai-javascript.git
cd dualeai-javascript
make install build
export DUALEAI_TOKEN=dualeai_your_token_here
export DUALEAI_AGENT_ID=your-agent-id
```

Set `DUALEAI_ENDPOINT` too when your administrator gives you another address, and `DUALEAI_TRUSTED_ROOTS_FILE` when they give you a root public key file.

## Run an example

The examples run live. Duale AI bills the time of each Task that they delegate, and your model provider bills its model calls. Ctrl+C ends the example, but a Task that Duale AI accepted goes on to its end.

Run an example from the root of the repository, with `node` or `bun`:

```bash
node examples/streaming-minimal.ts
```

| Example                                                      | What it shows                                                                         | Also needs                                                       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [`streaming-minimal.ts`](streaming-minimal.ts)               | Print an answer while it is written                                                   | Nothing                                                          |
| [`streaming-web-ui-pattern.ts`](streaming-web-ui-pattern.ts) | Keep the text and the status of an answer apart, as a screen shows them               | Nothing                                                          |
| [`continuation-demo.ts`](continuation-demo.ts)               | Continue a Task, and get a typed result from the second one                           | Nothing                                                          |
| [`tool-execution.ts`](tool-execution.ts)                     | Let a Task call one of your functions                                                 | [An Agent of its own](#run-the-tool-examples)                    |
| [`inventory-agent.ts`](inventory-agent.ts)                   | Declare several Tools, make one safe to call twice, and keep a secret out of an error | [An Agent of its own](#run-the-tool-examples)                    |
| [`document-upload.ts`](document-upload.ts)                   | Send a file with a Task                                                               | [A file](#run-the-document-examples)                             |
| [`library-management.ts`](library-management.ts)             | Create a Library, add a document, and read both back                                  | Nothing                                                          |
| [`follow-task/`](follow-task)                                | Follow a Task from a web page, through Node, Cloudflare Workers, or AWS Lambda        | [Your sign-in, to put it online](#follow-a-task-from-a-web-page) |

## Run the Tool examples

A Tool example replaces the Tools that any other SDK Tool Host offers to the same Agent. So before you run one, ask your administrator for an Agent that serves only the examples, and use its ID, with a token of the service account supplied with it.

## Run the document examples

Each document example creates a Library that the service account supplied with your Agent can already use. Only a person can delete this Library, in the Dashboard.

`document-upload.ts` takes the path of a file of a [supported kind](https://duale.ai/en/docs/libraries/limits#what-one-file-can-be):

```bash
node examples/document-upload.ts path/to/file.pdf
```

## Follow a Task from a web page

The page asks a question, then shows the answer while it is written. Reload it: it opens the same Task again. Its server holds the token, chooses the Task ID, and checks who owns a Task before it opens it.

**Before you put it online, put your own sign-in in `signedInPerson()` of [`site.ts`](follow-task/site.ts).** Until then, the server accepts questions only on your computer, and answers 401 anywhere else.

| File                                                       | What it is                                                                                |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [`site.ts`](follow-task/site.ts)                           | The page, the sign-in, the owner of a Task, and the answers that Workers and Lambda share |
| [`server.ts`](follow-task/server.ts)                       | Node's own server. In Express, `toResponse(res)` is the same                              |
| [`cloudflare-worker.ts`](follow-task/cloudflare-worker.ts) | Cloudflare Workers                                                                        |
| [`aws-lambda.ts`](follow-task/aws-lambda.ts)               | AWS Lambda, behind a function URL                                                         |

With Node, run the server and open `http://localhost:3000`:

```bash
node examples/follow-task/server.ts
```

With Cloudflare Workers, run the Worker on your computer and open the address that it prints. Online, the token is a [secret](https://developers.cloudflare.com/workers/configuration/secrets/) of the Worker, and `DUALEAI_AGENT_ID` is one of its variables.

```bash
npx wrangler dev examples/follow-task/cloudflare-worker.ts --compatibility-date 2026-12-01 --var "DUALEAI_TOKEN:$DUALEAI_TOKEN" --var "DUALEAI_AGENT_ID:$DUALEAI_AGENT_ID"
```

With AWS Lambda, make one file of the example, and deploy it as the handler `index.handler` of a Node function. Give the function the variables `DUALEAI_TOKEN` and `DUALEAI_AGENT_ID`, and a [function URL](https://docs.aws.amazon.com/lambda/latest/dg/urls-configuration.html) whose invoke mode is `RESPONSE_STREAM`.

```bash
npx esbuild examples/follow-task/aws-lambda.ts --bundle --platform=node --format=esm --outfile=index.mjs
```

## Project links

- [Package README](../README.md)
- [SDK documentation](https://duale.ai/en/docs/sdk)
- [Issues](https://github.com/dualeai/dualeai-javascript/issues)
- [Security policy](https://github.com/dualeai/dualeai-javascript/security/policy)
