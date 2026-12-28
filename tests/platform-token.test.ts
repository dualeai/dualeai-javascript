import assert from "node:assert/strict";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { inspect } from "node:util";
import { resolveConfig } from "../dist/config.js";
import { DualeAIAuthError, DualeAIConnectionError } from "../dist/exceptions.js";
import type { CredentialProvider } from "../dist/platform-token.js";
import type { Logger, SignInCredential } from "../dist/types.js";
import { ACCESS_TOKEN, refused, startPlatform, type OuterRequest, type Platform } from "./support/platform.ts";
import { problem, until } from "./support/shared.ts";

const HOUR = 3_600_000;
const MINUTE = 60_000;
const waiting = new AbortController().signal;

let platform: Platform;
let warnings: unknown[][];
beforeEach(async () => {
  platform = await startPlatform();
  warnings = [];
});
afterEach(async () => {
  await platform.stop();
});

const logger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: (...line) => {
    warnings.push(line);
  },
  error: () => undefined,
};
function agent(token: string): CredentialProvider {
  return resolveConfig({ endpoint: platform.endpoint, token, logger }).credentials;
}
function person(getCredential: () => Promise<SignInCredential>): CredentialProvider {
  const { endpoint } = platform;
  return resolveConfig({ signIn: { getCredential }, tenantId: "acme", agentId: "stock-desk", endpoint, logger })
    .credentials;
}
/** What the platform of the tests accepts as a proof (RFC 9449): the request and the nonce that it is for. */
function proof(url: string, method: string, nonce: string | undefined): Promise<string> {
  return Promise.resolve(`${method} ${url} ${String(nonce)}`);
}
function signedIn(): Promise<SignInCredential> {
  return Promise.resolve({ accessToken: ACCESS_TOKEN, createProof: proof });
}
function bodyOf(request: OuterRequest | undefined): Record<string, unknown> {
  return JSON.parse(Buffer.from(request?.body ?? []).toString()) as Record<string, unknown>;
}
/** Moves the clock of the program, which `Date.now()` and `performance.now()` both read. */
function clock(t: TestContext): (ms: number) => void {
  let ahead = 0;
  const [date, monotonic] = [Date.now.bind(Date), performance.now.bind(performance)];
  t.mock.method(Date, "now", () => date() + ahead);
  t.mock.method(performance, "now", () => monotonic() + ahead);
  return (ms) => {
    ahead += ms;
  };
}
/** Asks for the credential, and ends at once a wait of several seconds that starts with the call. */
function hurried(t: TestContext, credentials: CredentialProvider): ReturnType<CredentialProvider["get"]> {
  const waits: (() => void)[] = [];
  const timers = t.mock.method(globalThis, "setTimeout", (end: () => void) => void waits.push(end));
  const token = credentials.get(waiting);
  // The timers of `fetch` come later, and stay real.
  timers.mock.restore();
  for (const end of waits) end();
  return token;
}

test("the secret is the one that the Python SDK computes from the same keys", async (t: TestContext) => {
  // The private key of the client is 32 bytes 0x77, in the PKCS #8 form of RFC 8410.
  const pkcs8 = Buffer.from(`302e020100300506032b656e04220420${"77".repeat(32)}`, "hex");
  const issuer = "ce8d3ad1ccb633ec7b70c17814a5c76ecd029685050d344745ba05870e587d59";
  const { subtle } = crypto;
  const privateKey = await subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, false, ["deriveBits"]);
  const publicKey = await subtle.importKey("raw", Buffer.from(issuer, "hex"), { name: "X25519" }, true, []);
  t.mock.method(subtle, "generateKey", () => Promise.resolve({ privateKey, publicKey }));
  platform.intercept(() => ({
    status: 201,
    body: JSON.stringify({
      psk_id: "ab".repeat(64),
      issuer_public_key: issuer,
      identity: "agent:stock-desk",
      tenant_id: "acme",
      assurance_level: "aal2",
      valid_until: new Date(Date.now() + HOUR).toISOString(),
    }),
  }));
  const token = await agent(platform.token).get(waiting);
  assert.equal(token.psk, "dualeai_6022dc966a28a0bcb0989f498d97424aa6fba22d096906b5aa50cc5a77fea81d");
  assert.equal(token.pskId, "ab".repeat(64));
});

test("an API token says alone whom it acts for", async () => {
  const { caller } = await agent(platform.token).get(waiting);
  assert.deepEqual(caller, { tenantId: "acme", agentId: "stock-desk", tasksPath: "/v1/hpke/tasks" });
  const [request] = platform.outer;
  assert.equal(request?.headers["authorization"], `Bearer ${platform.token}`);
  assert.equal(request.headers["content-type"], "application/json");
  assert.deepEqual(Object.keys(bodyOf(request)), ["client_public_key"]);
});

test("a person proves each request of the exchange, and acts on the Agent of the options", async () => {
  const { caller } = await person(signedIn).get(waiting);
  assert.deepEqual(caller, {
    tenantId: "acme",
    agentId: "stock-desk",
    tasksPath: "/v1/hpke/tenants/acme/agents/stock-desk/tasks",
  });
  const url = "https://platform.test/profile/v1/raw/platform-token";
  assert.deepEqual(
    platform.outer.map(({ headers }) => [headers["authorization"], headers["dpop"]]),
    [
      [`DPoP ${ACCESS_TOKEN}`, `POST ${url} undefined`],
      [`DPoP ${ACCESS_TOKEN}`, `POST ${url} nonce-1`],
    ],
  );
  const [first, second] = platform.outer.map(bodyOf);
  assert.equal(first?.["tenant_id"], "acme");
  assert.deepEqual(first, second);
});

test("every SDK object of one API token shares one exchange, and each person has their own", async () => {
  const [one, other] = [agent(platform.token), agent(platform.token)];
  const tokens = await Promise.all(Array.from({ length: 50 }, () => [one.get(waiting), other.get(waiting)]).flat());
  assert.equal(new Set(tokens.map(({ pskId }) => pskId)).size, 1);
  assert.equal(platform.outer.length, 1);

  const [ada, bob] = [person(signedIn), person(signedIn)];
  assert.notEqual((await ada.get(waiting)).pskId, (await bob.get(waiting)).pskId);
});

test("a credential near its end is renewed by one call, while the others use it", async (t: TestContext) => {
  const advance = clock(t);
  const credentials = agent(platform.token);
  const first = await credentials.get(waiting);
  advance(MINUTE);
  assert.equal((await credentials.get(waiting)).pskId, first.pskId);
  advance(8 * HOUR - 10 * MINUTE);
  const tokens = await Promise.all(Array.from({ length: 20 }, () => credentials.get(waiting)));
  assert.equal(tokens.filter(({ pskId }) => pskId === first.pskId).length, 19);
  assert.equal(platform.outer.length, 2);
  assert.notEqual((await credentials.get(waiting)).pskId, first.pskId);
  assert.equal(platform.outer.length, 2);
});

test("while a renewal fails, the credential is used to its end, with one try and one warning a minute", async (t: TestContext) => {
  const advance = clock(t);
  const credentials = agent(platform.token);
  const first = await credentials.get(waiting);
  platform.intercept(() => refused(503, "SERVICE_UNAVAILABLE", "Try again"));
  advance(8 * HOUR - 10 * MINUTE);
  for (const tries of [1, 2]) {
    for (let i = 0; i < 5; i += 1) assert.equal((await credentials.get(waiting)).pskId, first.pskId);
    assert.deepEqual([platform.outer.length, warnings.length], [1 + tries, tries]);
    advance(MINUTE);
  }
  assert.match(String(warnings[0]?.[0]), /ends in 10 min/);
  const printed = inspect(warnings, { depth: Infinity, showHidden: true });
  for (const secret of [platform.token, first.psk]) assert.ok(!printed.includes(secret), printed);

  advance(10 * MINUTE);
  await assert.rejects(credentials.get(waiting));
  platform.intercept(() => undefined);
  assert.notEqual((await credentials.get(waiting)).pskId, first.pskId);
});

test("a renewal that gets no answer holds no call for its whole limit, and still serves the next ones", async (t: TestContext) => {
  const advance = clock(t);
  const credentials = agent(platform.token);
  const first = await credentials.get(waiting);
  const gate = Promise.withResolvers<undefined>();
  platform.intercept(() => gate.promise);
  advance(8 * HOUR - 10 * MINUTE);
  let used = "";
  const use = ({ pskId }: { pskId: string }) => {
    used = pskId;
  };
  void hurried(t, credentials).then(use);
  await until(() => used !== "");
  assert.equal(used, first.pskId);
  assert.match(String(warnings[0]?.[0]), /ends in 10 min/);

  gate.resolve(undefined);
  await until(() => {
    void credentials.get(waiting).then(use);
    return used !== first.pskId;
  });
  assert.deepEqual([platform.outer.length, warnings.length], [2, 1]);
});

test("a refused API token is an error of the token, with the words of the platform", async () => {
  platform.intercept(() => refused(403, "AUTHORIZATION_FAILED", "Not accepted"));
  await assert.rejects(agent(platform.token).get(waiting), (error) => {
    assert.ok(error instanceof DualeAIAuthError);
    assert.deepEqual([error.code, error.retryable], ["AUTHORIZATION_FAILED", false]);
    assert.match(error.message, /Not accepted/);
    return true;
  });
});

test("a refused proof is an error of the sign-in, with the reason and the function to check", async () => {
  const headers = { "www-authenticate": 'DPoP error="invalid_dpop_proof"' };
  const body = JSON.stringify(problem(401, "AUTHENTICATION_FAILED", "The proof names another address"));
  platform.intercept(() => ({ status: 401, headers, body }));
  await assert.rejects(person(signedIn).get(waiting), (error) => {
    assert.ok(error instanceof DualeAIAuthError);
    assert.match(error.message, /The proof names another address.*`createProof\(\)`/);
    assert.deepEqual([error.code, error.retryable], ["AUTHENTICATION_FAILED", false]);
    return true;
  });
  assert.equal(platform.outer.length, 1, "the same function would write the same proof");
});

test("a sign-in that gives no usable credential is an error, and nothing leaves", async () => {
  const ended = new Error("the session ended");
  const noProof = (): Promise<string> => {
    throw ended;
  };
  for (const getCredential of [
    () => Promise.reject(ended),
    () => Promise.resolve({ accessToken: ACCESS_TOKEN, createProof: noProof }),
  ]) {
    await assert.rejects(person(getCredential).get(waiting), (error) => {
      assert.ok(error instanceof DualeAIAuthError);
      assert.equal(error.cause, ended);
      return true;
    });
  }
  for (const accessToken of [platform.token, "secret-line-1\nsecret-line-2", "", undefined]) {
    const credential = { accessToken, createProof: proof } as SignInCredential;
    await assert.rejects(person(() => Promise.resolve(credential)).get(waiting), (error) => {
      assert.ok(error instanceof DualeAIAuthError);
      // Whole lines of the secret: a printed error also holds the folder of this package.
      const printed = inspect(error, { showHidden: true });
      for (const line of accessToken?.split("\n") ?? []) assert.ok(line === "" || !printed.includes(line), printed);
      return true;
    });
  }
  assert.equal(platform.outer.length, 0);
});

test("a sign-in that gives nothing is refused too, and is not taken for an outage", async () => {
  for (const nothing of [null, undefined]) {
    const getCredential = () => Promise.resolve(nothing as unknown as SignInCredential);
    await assert.rejects(person(getCredential).get(waiting), (error) => {
      assert.ok(error instanceof DualeAIAuthError, inspect(error));
      assert.match(error.message, /The sign-in gave no credential/);
      return true;
    });
  }
  assert.equal(platform.outer.length, 0);
});

test("an answer that is no credential is an error that names the place and not the value", async () => {
  for (const body of ['{"psk_id":"a-wrong-value"}', "<p>a-wrong-value</p>"]) {
    platform.intercept(() => ({ status: 201, body }));
    await assert.rejects(agent(platform.token).get(waiting), (error) => {
      assert.ok(error instanceof DualeAIConnectionError, inspect(error));
      assert.match(error.message, /the credential/);
      assert.equal(error.retryable, false);
      assert.doesNotMatch(inspect(error, { depth: Infinity, showHidden: true }), /a-wrong-value/);
      return true;
    });
  }
});

test("an exchange goes on when a call that waits for it is given up", async (t: TestContext) => {
  const gate = Promise.withResolvers<undefined>();
  platform.intercept(() => gate.promise);
  const credentials = agent(platform.token);
  const reason = new Error("the visitor left");
  const leaving = new AbortController();
  const givenUp = credentials.get(leaving.signal);
  // Without a credential to use, it has no other limit than the one of the exchange.
  const patient = hurried(t, credentials);
  leaving.abort(reason);
  await assert.rejects(givenUp, (error) => error === reason);
  gate.resolve(undefined);
  assert.equal((await patient).caller.agentId, "stock-desk");
  assert.equal(platform.outer.length, 1);
});
