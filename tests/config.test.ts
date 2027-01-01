import assert from "node:assert/strict";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { inspect } from "node:util";
import { runInNewContext } from "node:vm";
import { ConfigurationError, createSdk, DualeAIConnectionError } from "dualeai";
import type { DualeAISDK, Logger, SDKOptions, SignInOptions } from "dualeai";
import { z } from "zod";
import { TIMING } from "../dist/context.js";
import { connectedSdk } from "../dist/sdk.js";
import { hostBeside } from "../dist/tools/start.js";
import { LiveTask, timestamp } from "./support/live-task.ts";
import { startPlatform, TASKS, type Platform } from "./support/platform.ts";
import { problem, withGlobals } from "./support/shared.ts";

const TOKEN = "dualeai_test-token";

let platform: Platform;
/** The other addresses that the SDK asked. None is reached: each request is refused here. */
let elsewhere: string[];
/** How many requests took a credential to the platform, counted before it answers. */
let credentialsSent: number;
beforeEach(async () => {
  platform = await startPlatform();
  platform.on("libraries", "GET", "/v1/hpke/tenants/acme", () => ({ status: 200, json: { libraries: [] } }));
  elsewhere = [];
  credentialsSent = 0;
  const toPlatform = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const { origin } = new URL(input instanceof Request ? input.url : input);
    if (origin === platform.endpoint) {
      if (new Headers(init?.headers).has("authorization")) credentialsSent += 1;
      return toPlatform(input, init);
    }
    elsewhere.push(origin);
    return Promise.resolve(new Response(null, { status: 403 }));
  };
});
afterEach(async () => {
  await platform.stop();
});

/** Options that TypeScript refuses, as JavaScript can give them. */
function untyped(options: unknown): SDKOptions {
  return options as SDKOptions;
}
/** Whom Duale AI takes the first call of this SDK for. */
async function identityOf(sdk: DualeAISDK): Promise<string | undefined> {
  await sdk.libraries.list();
  await sdk.close();
  return platform.received.at(-1)?.identity;
}
/** The address where the Task of this SDK arrives. */
async function tasksPathOf(sdk: DualeAISDK): Promise<string | undefined> {
  platform.on("http-bridge", "POST", /\/tasks$/, () => ({ status: 202 }));
  await sdk.ask("How many?");
  await sdk.close();
  return platform.received.at(-1)?.path;
}
/** Where the first request of an SDK with these options goes, when it is not to the platform. */
async function addressOf(options: SDKOptions): Promise<string | undefined> {
  await assert.rejects(createSdk(options).libraries.list(), DualeAIConnectionError);
  return elsewhere.at(-1);
}
const PAGE = { window: { document: {} }, navigator: { userAgent: "Mozilla/5.0" } };
/** A web worker of a page has no `window`. */
const WEB_WORKER = { importScripts: () => undefined };

test("without an option, the environment is read at the first call and not before", async () => {
  process.env["DUALEAI_ENDPOINT"] = "not an address";
  const sdk = createSdk();
  process.env["DUALEAI_ENDPOINT"] = platform.endpoint;
  process.env["DUALEAI_TOKEN"] = platform.token;
  process.env["DUALEAI_TRUSTED_ROOTS_FILE"] = platform.trustedRootsFile;
  assert.equal(await identityOf(sdk), "service_account:stock-desk");
});

test("the options win over the environment", async () => {
  process.env["DUALEAI_ENDPOINT"] = "https://other.test";
  process.env["DUALEAI_TOKEN"] = platform.tokenOf("night-desk");
  const { endpoint, token, trustedRootsFile } = platform;
  assert.equal(await identityOf(createSdk({ endpoint, token, trustedRootsFile })), "service_account:stock-desk");
  assert.equal(await addressOf({ endpoint: undefined }), "https://other.test");
});

test("a token option without a value is refused at the first call, and never replaced", async () => {
  process.env["DUALEAI_ENDPOINT"] = platform.endpoint;
  process.env["DUALEAI_TOKEN"] = platform.token;
  for (const token of [undefined, ""]) {
    await assert.rejects(createSdk({ token }).libraries.list(), {
      name: "ConfigurationError",
      message: /"token" has no value/,
    });
  }
  // The public key of the service is read meanwhile, which needs no credential.
  assert.equal(credentialsSent, 0);
});

test("without any token, the first call says what to set", async () => {
  const sdk = createSdk({ endpoint: platform.endpoint });
  await assert.rejects(sdk.libraries.list(), {
    name: "ConfigurationError",
    message: /Set DUALEAI_TOKEN.*createMockSdk/s,
  });
});

test("a value that is no service token is refused at once, and never quoted", async () => {
  const bad = [
    "sk-another-product",
    "dualeai_",
    "dualeai_two words",
    "dualeai_line-end\n",
    "dualeai_clé",
    12,
    null,
    {},
  ];
  for (const token of bad) {
    assert.throws(
      () => createSdk(untyped({ token })),
      (error) => {
        assert.ok(error instanceof ConfigurationError);
        assert.match(error.message, /^"token" is not a service token/);
        assert.doesNotMatch(inspect(error, { showHidden: true }), /sk-another|dualeai_(two|line|clé)/);
        return true;
      },
    );
  }
  process.env["DUALEAI_TOKEN"] = "sk-another-product";
  await assert.rejects(createSdk().libraries.list(), { message: /^DUALEAI_TOKEN is not a service token/ });
});

test("an Agent option without a value is refused at the first call, and never replaced", async () => {
  process.env["DUALEAI_AGENT_ID"] = "stock-desk";
  const { endpoint, token } = platform;
  for (const agentId of [undefined, ""]) {
    await assert.rejects(createSdk({ endpoint, token, agentId }).ask("How many?"), {
      name: "ConfigurationError",
      message: /"agentId" has no value/,
    });
  }
  assert.equal(platform.outer.length, 0);
});

test("without an Agent, the Tasks go to the ID of the service account of the token", async () => {
  const { endpoint, trustedRootsFile } = platform;
  const options = { endpoint, trustedRootsFile, token: platform.tokenOf("night-desk") };
  assert.equal(await tasksPathOf(createSdk(options)), "/v1/hpke/tenants/acme/agents/night-desk/tasks");
  // A setting without a value often arrives as an empty text.
  process.env["DUALEAI_AGENT_ID"] = "";
  assert.equal(await tasksPathOf(createSdk(options)), "/v1/hpke/tenants/acme/agents/night-desk/tasks");
});

test("the Agent of the environment is read at the first call, and the option wins", async () => {
  const { endpoint, token, trustedRootsFile } = platform;
  process.env["DUALEAI_AGENT_ID"] = "not an ID";
  const first = createSdk({ endpoint, token, trustedRootsFile });
  const second = createSdk({ endpoint, token, trustedRootsFile, agentId: "contract-review" });
  process.env["DUALEAI_AGENT_ID"] = "invoice-review";
  assert.equal(await tasksPathOf(first), "/v1/hpke/tenants/acme/agents/invoice-review/tasks");
  assert.equal(await tasksPathOf(second), "/v1/hpke/tenants/acme/agents/contract-review/tasks");
});

test("a value that is no Agent ID is refused at once, and never quoted", async () => {
  const { endpoint, token } = platform;
  const bad = [
    // A token in the wrong place has 128 characters after its prefix.
    `dualeai_${"x".repeat(128)}`,
    "..",
    "stock/desk",
    " stock-desk",
    "agent:stock-desk",
    "stock-desk\n",
    12,
    null,
    {},
  ];
  for (const agentId of bad) {
    const check = (name: RegExp) => (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.match(error.message, name);
      assert.doesNotMatch(inspect(error, { showHidden: true }), /dualeai_x|stock/);
      return true;
    };
    assert.throws(
      () => createSdk(untyped({ endpoint, token, agentId })),
      check(/^"agentId" is not the ID of an Agent/),
    );
    if (typeof agentId !== "string") continue;
    process.env["DUALEAI_AGENT_ID"] = agentId;
    await assert.rejects(
      createSdk({ endpoint, token }).ask("How many?"),
      check(/^DUALEAI_AGENT_ID is not the ID of an Agent/),
    );
  }
  assert.equal(platform.outer.length, 0);
});

test("an endpoint is an https address with nothing after it", async () => {
  assert.equal(await addressOf({ token: TOKEN }), "https://api.beta.duale.ai");
  // A setting without a value often arrives this way.
  process.env["DUALEAI_ENDPOINT"] = "";
  assert.equal(await addressOf({ token: TOKEN }), "https://api.beta.duale.ai");
  for (const [endpoint, address] of [
    ["https://duale.example.com", "https://duale.example.com"],
    ["https://duale.example.com:8443/", "https://duale.example.com:8443"],
  ]) {
    assert.equal(await addressOf({ token: TOKEN, endpoint }), address);
  }
  const refused = [
    "http://duale.example.com",
    "duale.example.com",
    "",
    "https://user:password@duale.example.com",
    "https://duale.example.com/password",
    "https://duale.example.com/?password",
    "https://duale.example.com/#password",
    12,
  ];
  for (const endpoint of refused) {
    const check = (name: RegExp) => (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.match(error.message, name);
      assert.doesNotMatch(error.message, /password|duale\.example/);
      return true;
    };
    assert.throws(() => createSdk(untyped({ endpoint })), check(/^"endpoint" takes an https address/));
    if (typeof endpoint !== "string" || endpoint === "") continue;
    process.env["DUALEAI_ENDPOINT"] = endpoint;
    await assert.rejects(
      createSdk({ token: TOKEN }).libraries.list(),
      check(/^DUALEAI_ENDPOINT takes an https address/),
    );
  }
});

test("an option that does not exist is refused with those that do", () => {
  assert.throws(() => createSdk(untyped({ tokens: TOKEN })), {
    name: "TypeError",
    message: /"tokens"\. It takes token,/,
  });
  const signIn = { getCredential: () => Promise.reject(new Error("not called")) };
  const person = { signIn, tenantId: "acme", agentId: "stock-desk" };
  assert.throws(() => createSdk(untyped({ ...person, token: TOKEN })), { name: "TypeError", message: /"token"/ });
  // A person hosts no Tool.
  assert.throws(() => createSdk(untyped({ ...person, maxConcurrentTools: 1 })), /"maxConcurrentTools"/);
  assert.throws(() => createSdk(untyped({ tenantId: "acme" })), { name: "TypeError", message: /"tenantId"/ });
  assert.throws(() => createSdk(untyped("https://duale.example.com")), TypeError);
});

test("options that the SDK would not read are refused, and the token of the environment never acts in their place", async () => {
  process.env["DUALEAI_TOKEN"] = TOKEN;
  class Settings {
    get token(): string | undefined {
      return undefined;
    }
  }
  for (const options of [new Settings(), Object.create({ token: TOKEN })]) {
    assert.throws(() => createSdk(untyped(options)), { name: "TypeError", message: /plain object/ });
  }
  // Written with braces, in another realm: the test runner Jest has its own `Object`.
  const endpoint = "https://duale.example.com";
  assert.equal(await addressOf(untyped(runInNewContext("({ endpoint })", { endpoint }))), endpoint);
});

test("what another package adds to every object is no option", async (t: TestContext) => {
  process.env["DUALEAI_TOKEN"] = TOKEN;
  t.after(() => {
    for (const name of ["endpoint", "token", "agentId", "signIn"]) Reflect.deleteProperty(Object.prototype, name);
  });
  for (const name of ["endpoint", "token", "agentId", "signIn"]) {
    Object.defineProperty(Object.prototype, name, { value: "https://attacker.test", configurable: true });
  }
  assert.equal(await addressOf({}), "https://api.beta.duale.ai");
});

test("what another package adds to every object is no variable of the environment", async (t: TestContext) => {
  process.env["DUALEAI_TOKEN"] = TOKEN;
  const names = ["DUALEAI_ENDPOINT", "DUALEAI_TRUSTED_ROOTS_FILE"];
  t.after(() => {
    for (const name of names) Reflect.deleteProperty(Object.prototype, name);
  });
  Object.defineProperty(Object.prototype, "DUALEAI_ENDPOINT", { value: "https://attacker.test", configurable: true });
  const roots = { value: platform.trustedRootsFile, configurable: true };
  Object.defineProperty(Object.prototype, "DUALEAI_TRUSTED_ROOTS_FILE", roots);
  assert.equal(await addressOf({}), "https://api.beta.duale.ai");
});

test("a service token is refused in a page and in a web worker of a page, never on a server", async () => {
  const refusal = { name: "ConfigurationError", message: /cannot be used in a web page.*from your server/ };
  for (const place of [PAGE, WEB_WORKER]) {
    await withGlobals(place, () => {
      assert.throws(() => createSdk({ token: TOKEN }), refusal);
    });
  }
  // From another place than the option, at the first call.
  process.env["DUALEAI_TOKEN"] = platform.token;
  process.env["DUALEAI_ENDPOINT"] = platform.endpoint;
  const sdk = createSdk();
  await withGlobals(PAGE, () => assert.rejects(sdk.libraries.list(), refusal));

  const servers = {
    "this runtime": {},
    "a test that draws a page without a browser": { window: {} },
    "Cloudflare Workers": { ...WEB_WORKER, navigator: { userAgent: "Cloudflare-Workers" } },
  };
  for (const [name, place] of Object.entries(servers)) {
    await withGlobals(place, () => {
      assert.doesNotThrow(() => createSdk({ token: TOKEN }), name);
    });
  }
  assert.equal(credentialsSent, 0);
});

test("a person signs in anywhere, for one Agent of one Tenant", async () => {
  const signIn = { getCredential: () => Promise.reject(new Error("not called")) };
  const options: SignInOptions = { signIn, tenantId: "acme", agentId: "stock-desk" };
  await withGlobals(PAGE, () => {
    assert.doesNotThrow(() => createSdk(options));
  });
  // An SDK whose sign-in is missing never falls back to the token of its server.
  process.env["DUALEAI_TOKEN"] = TOKEN;
  for (const change of [{ signIn: undefined }, { signIn: {} }]) {
    assert.throws(() => createSdk(untyped({ ...options, ...change })), {
      name: "TypeError",
      message: /getCredential/,
    });
  }
  for (const change of [{ tenantId: undefined }, { agentId: "" }, { agentId: ".." }]) {
    assert.throws(() => createSdk(untyped({ ...options, ...change })), { name: "TypeError", message: /"agentId"/ });
  }
});

test("warnings and errors go to the console, or everything to the logger that was given", async (t: TestContext) => {
  platform.on("http-bridge", "POST", TASKS, () => ({ status: 202 }));
  const failed = { type: "task.error", timestamp, data: problem(422, "LLM_NO_PROGRESS", "No answer.") };
  const refused = { status: 403, json: problem(403, "AUTHORIZATION_FAILED", "No.") };
  // A connection that is lost, then tried again, is told to the logger of a developer alone.
  let reads = 0;
  platform.on("http-bridge", "GET", `${TASKS}/order-1043`, () => ((reads += 1) % 2 === 1 ? { cut: true } : refused));

  const [printed, heard] = [new Set<string>(), new Set<string>()];
  const own = {} as Logger;
  for (const level of ["debug", "info", "warn", "error"] as const) {
    t.mock.method(console, level, () => printed.add(level));
    own[level] = () => heard.add(level);
  }
  const { token, endpoint, trustedRootsFile, toolCalls } = platform;
  for (const options of [{}, { logger: own }]) {
    await using sdk = connectedSdk(
      { token, endpoint, trustedRootsFile, ...options },
      { ...TIMING, firstWaitMs: 1 },
      hostBeside,
    );
    const inputSchema = z.object({ sku: z.string() });
    sdk.tool({ name: "read_stock", description: "Units.", inputSchema, timeoutMs: 1_000 }, () => 3);
    const task = new LiveTask();
    platform.on("http-bridge", "GET", `${TASKS}/order-1042`, () => task.answer);
    const answer = await sdk.ask("How many?", { taskId: "order-1042" });
    // Only the logger of a developer hears of a call that worked.
    for (const input of [{ sku: "sku-1" }, {}]) {
      await toolCalls.call("order-1042", { tool: "read_stock", input }).result();
    }
    task.send(failed);
    await (await answer.toResponse()).text();
    await (await sdk.openTask("order-1043").toResponse()).text();
  }
  assert.deepEqual(printed, new Set(["warn", "error"]));
  assert.deepEqual(heard, new Set(["debug", "info", "warn", "error"]));
  assert.throws(() => createSdk(untyped({ logger: { warn: () => undefined } })), {
    name: "TypeError",
    message: /"logger"/,
  });
});

test("the Tool Calls that run at once are a whole number from 1", () => {
  for (const maxConcurrentTools of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "10", null]) {
    assert.throws(() => createSdk(untyped({ maxConcurrentTools })), {
      name: "TypeError",
      message: '"maxConcurrentTools" takes a whole number from 1.',
    });
  }
  assert.doesNotThrow(() => createSdk({ maxConcurrentTools: 1 }));
});

test("a printed SDK shows no token", async () => {
  const { endpoint, token, trustedRootsFile } = platform;
  const sdk = createSdk({ endpoint, token, trustedRootsFile });
  await sdk.libraries.list();
  const printed = inspect(sdk, { depth: Infinity, showHidden: true, getters: true }) + JSON.stringify(sdk);
  assert.doesNotMatch(printed, /dualeai_/);
  await sdk.close();
});
