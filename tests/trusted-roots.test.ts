import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { inspect, promisify } from "node:util";
import { ConfigurationError, createSdk, DualeAIConnectionError } from "dualeai";
import type { SDKOptions } from "dualeai";
import { EXPIRED, KEYS } from "./support/keys.ts";
import { recordOf, shippedRootsModule, startPlatform, type Platform } from "./support/platform.ts";
import { quickSdk, quiet } from "./support/shared.ts";

/** As `python -m hpke_http.keys show` prints the root of the platform, and the root that signed `EXPIRED`. */
const PLATFORM_ROOT = "sha256:827258732912dec30748659d4494e2845f68dcf7dc468b641c4db40962f46c0c";
const EXPIRED_ROOT = "sha256:bd43bafa82690ec31fa731b6488e9b9cd2a56376cfc86304e787618941971569";

let platform: Platform;
let folder: string;
beforeEach(async () => {
  platform = await startPlatform();
  platform.on("libraries", "GET", "/v1/hpke/tenants/acme", () => ({ status: 200, json: { libraries: [] } }));
  folder = await mkdtemp(join(tmpdir(), "dualeai-"));
});
afterEach(async () => {
  await platform.stop();
  await rm(folder, { recursive: true, force: true });
});

/** The path of a new file that holds `text`. */
async function file(name: string, text: string): Promise<string> {
  const path = join(folder, name);
  await writeFile(path, text);
  return path;
}
/** The error of the first call of an SDK on the platform, or undefined when the call succeeds. */
async function firstCall(options: SDKOptions): Promise<unknown> {
  await using sdk = createSdk({ endpoint: platform.endpoint, token: platform.token, logger: quiet, ...options });
  const error: unknown = await sdk.libraries.list().then(
    () => undefined,
    (refusal: unknown) => refusal,
  );
  return error;
}
/** Each key GET of the platform answers `body`. */
function serveKey(body: Uint8Array): void {
  platform.intercept(({ method, url }) => {
    if (method !== "GET" || !url.endsWith("/v1/hpke")) return undefined;
    return { status: 200, headers: { "content-type": "application/octet-stream" }, body };
  });
}
/** Another copy of the package, which ships `roots` in the place of the roots of Duale AI. */
async function packageShipping(roots: string): Promise<typeof import("dualeai")> {
  const copy = join(folder, "package");
  await cp(new URL("../dist", import.meta.url), join(copy, "dist"), { recursive: true });
  await cp(new URL("../package.json", import.meta.url), join(copy, "package.json"));
  await symlink(new URL("../node_modules", import.meta.url), join(copy, "node_modules"));
  await writeFile(join(copy, "dist/shipped-roots.js"), shippedRootsModule(roots));
  return (await import(pathToFileURL(join(copy, "dist/index.js")).href)) as typeof import("dualeai");
}

test("without a roots file, a key that another root than Duale AI's signed ends the call, which is never sent", async () => {
  const error = await firstCall({});
  assert.ok(error instanceof ConfigurationError);
  assert.equal(error.retryable, false);
  assert.match(
    error.message,
    /^The key of https:\/\/platform\.test is signed by none of the roots of Duale AI that this version of the SDK knows \(trusted roots: sha256:[0-9a-f]{64}(, sha256:[0-9a-f]{64})*\)\. Install a newer version of the SDK\. .*"trustedRootsFile" or DUALEAI_TRUSTED_ROOTS_FILE to its root public key file\. If something on the way, such as a proxy, replaced the key, it can also have seen the service token: replace that token\. Your request was not sent\.$/,
  );
  assert.doesNotMatch(error.message, new RegExp(PLATFORM_ROOT));
  assert.deepEqual(platform.received, []);
});

test("without a roots file, a package trusts only the roots that it ships, and its refusal names them", async () => {
  // The package ships a root that did not sign the key of the platform.
  const { createSdk: ownSdk, ConfigurationError: Refusal } = await packageShipping(EXPIRED.root);
  await using sdk = ownSdk({ endpoint: platform.endpoint, token: platform.token, logger: quiet });
  const error: unknown = await sdk.libraries.list().then(
    () => undefined,
    (refusal: unknown) => refusal,
  );
  assert.ok(error instanceof Refusal);
  assert.equal(error.retryable, false);
  assert.equal(
    error.message,
    `The key of https://platform.test is signed by none of the roots of Duale AI that this version of the SDK knows (trusted roots: ${EXPIRED_ROOT}). Install a newer version of the SDK. For an installation of Duale AI in your own infrastructure, set "trustedRootsFile" or DUALEAI_TRUSTED_ROOTS_FILE to its root public key file. If something on the way, such as a proxy, replaced the key, it can also have seen the service token: replace that token. Your request was not sent.`,
  );
  assert.deepEqual(platform.received, []);
});

test("a roots file replaces the roots of Duale AI, and a logger of the developer hears which roots they are", async () => {
  const heard: unknown[] = [];
  const logger = { ...quiet, debug: (message: string, details?: object) => heard.push([message, details]) };
  assert.equal(await firstCall({ trustedRootsFile: platform.trustedRootsFile, logger }), undefined);
  const trusted = { trustedRoots: [PLATFORM_ROOT], file: platform.trustedRootsFile };
  assert.deepEqual(heard, [["The SDK uses only the keys that these roots signed", trusted]]);
});

test("a roots file of several roots trusts each of them, and no other", async () => {
  const root = await readFile(platform.trustedRootsFile, "utf8");
  assert.equal(await firstCall({ trustedRootsFile: await file("both.pem", EXPIRED.root + root) }), undefined);
  const opened = platform.received.length;
  const other = await file("other.pem", EXPIRED.root);
  const error = await firstCall({ trustedRootsFile: other });
  assert.ok(error instanceof ConfigurationError);
  assert.equal(error.retryable, false);
  assert.equal(
    error.message,
    `The key of https://platform.test is signed by none of ${other} (trusted roots: ${EXPIRED_ROOT}). Ask the administrator of the installation for its root public key file, and give it to "trustedRootsFile". If something on the way, such as a proxy, replaced the key, it can also have seen the service token: replace that token. Your request was not sent.`,
  );
  assert.equal(platform.received.length, opened);
});

test("the environment names the roots file at the first call, and the option wins over it", async () => {
  await using sdk = createSdk({ endpoint: platform.endpoint, token: platform.token, logger: quiet });
  process.env["DUALEAI_TRUSTED_ROOTS_FILE"] = platform.trustedRootsFile;
  await sdk.libraries.list();
  process.env["DUALEAI_TRUSTED_ROOTS_FILE"] = await file("other.pem", EXPIRED.root);
  assert.equal(await firstCall({ trustedRootsFile: platform.trustedRootsFile }), undefined);
  const error = await firstCall({});
  assert.ok(error instanceof ConfigurationError);
  assert.match(error.message, /give it to DUALEAI_TRUSTED_ROOTS_FILE\./);
});

test("a roots file without an endpoint is refused at the first call, before anything is sent", async (t: TestContext) => {
  const fetch = t.mock.method(globalThis, "fetch");
  const options = { token: platform.token, logger: quiet };
  await assert.rejects(createSdk({ ...options, trustedRootsFile: platform.trustedRootsFile }).libraries.list(), {
    name: "ConfigurationError",
    message:
      '"trustedRootsFile" is set, so set "endpoint" or DUALEAI_ENDPOINT too, to the address of the same installation of Duale AI.',
  });
  process.env["DUALEAI_TRUSTED_ROOTS_FILE"] = platform.trustedRootsFile;
  await assert.rejects(createSdk(options).libraries.list(), {
    name: "ConfigurationError",
    message: /^DUALEAI_TRUSTED_ROOTS_FILE is set, so set "endpoint" or DUALEAI_ENDPOINT too/,
  });
  assert.equal(fetch.mock.callCount(), 0);
  // An endpoint of the environment is one too.
  process.env["DUALEAI_ENDPOINT"] = platform.endpoint;
  await createSdk(options).libraries.list();
});

test("a file that holds no root public key is refused at the first call, with the reason, and never quoted", async () => {
  const root = await readFile(platform.trustedRootsFile, "utf8");
  const { privateKey } = generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const certificate = "-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUZ\n-----END CERTIFICATE-----\n";
  const damaged = "holds a root public key that is damaged, or of another kind.";
  const cases: [string, string, string][] = [
    ["an empty file", "", "holds no root public key. Give the root public key file"],
    ["the private key of a service", KEYS[0].privateKey, "holds a private key: the SDK never reads one"],
    ["a root beside any private key", root + privateKey, "holds a private key: the SDK never reads one"],
    ["a certificate", certificate, "holds a certificate. Give the root public key file instead"],
    ["a key record", KEYS[0].keyRecord, "holds a key that is not a root public key"],
    // Refused even beside a whole root: no block is left out.
    ["a root beside one cut in two", root + root.slice(0, root.length / 2), damaged],
    ["a root with a character outside base64", root.replace("M", "!"), damaged],
  ];
  for (const [index, [name, text, reason]] of cases.entries()) {
    const path = await file(`${String(index)}.pem`, text);
    const error = await firstCall({ trustedRootsFile: path });
    assert.ok(error instanceof ConfigurationError, name);
    assert.equal(error.retryable, false, name);
    assert.ok(error.message.startsWith(`"trustedRootsFile" names ${path}, which ${reason}`), error.message);
    // No line of a key in the file, those of a private key included.
    const shown = inspect(error, { showHidden: true });
    for (const line of text.split("\n").filter((one) => one !== "" && !one.startsWith("-----"))) {
      assert.ok(!shown.includes(line), name);
    }
  }
  // The file is read before the exchange.
  assert.deepEqual(platform.outer, []);
});

test("a path that names no file is refused at the first call, and the file is read again at the next one", async () => {
  const missing = join(folder, "roots.pem");
  await using sdk = createSdk({ endpoint: platform.endpoint, token: platform.token, trustedRootsFile: missing });
  await assert.rejects(sdk.libraries.list(), {
    name: "ConfigurationError",
    message: `"trustedRootsFile" names ${missing}, which does not exist.`,
  });
  await writeFile(missing, await readFile(platform.trustedRootsFile));
  await sdk.libraries.list();

  const notFile = await firstCall({ trustedRootsFile: folder });
  assert.ok(notFile instanceof ConfigurationError);
  assert.equal(notFile.message, `"trustedRootsFile" names ${folder}, which is not a file.`);
  // A relative path, from the folder of the process.
  const relative = await firstCall({ trustedRootsFile: "missing-roots.pem" });
  assert.ok(relative instanceof ConfigurationError);
  assert.equal(relative.message, `"trustedRootsFile" names ${resolve("missing-roots.pem")}, which does not exist.`);
});

test("the text of a key in the place of the path is refused, and never quoted", async () => {
  const root = await readFile(platform.trustedRootsFile, "utf8");
  const words = "takes the path of the root public key file of an installation of Duale AI, not its text.";
  for (const value of [root, KEYS[0].privateKey, "", 12]) {
    assert.throws(
      () => createSdk({ endpoint: platform.endpoint, trustedRootsFile: value as string }),
      (error: unknown) => {
        assert.ok(error instanceof ConfigurationError);
        assert.equal(error.message, `"trustedRootsFile" ${words}`);
        return true;
      },
    );
  }
  process.env["DUALEAI_TRUSTED_ROOTS_FILE"] = KEYS[0].privateKey;
  const error = await firstCall({});
  assert.ok(error instanceof ConfigurationError);
  assert.equal(error.message, `DUALEAI_TRUSTED_ROOTS_FILE ${words}`);
  assert.ok(!inspect(error, { showHidden: true }).includes(KEYS[0].privateKey.split("\n")[1] ?? "-----"));
  assert.deepEqual(platform.outer, []);
});

test("a service token in the place of the path is refused, and never quoted, while a file named like one is a path", async () => {
  const words = `holds a service token, not the path of a file. Give the path of the root public key file of an installation of Duale AI.`;
  const { token } = platform;
  assert.throws(() => createSdk({ endpoint: platform.endpoint, trustedRootsFile: token }), {
    name: "ConfigurationError",
    message: `"trustedRootsFile" ${words}`,
  });
  assert.doesNotThrow(() => createSdk({ endpoint: platform.endpoint, trustedRootsFile: "dualeai_roots.pem" }));
  process.env["DUALEAI_TRUSTED_ROOTS_FILE"] = token;
  const error = await firstCall({});
  assert.ok(error instanceof ConfigurationError);
  assert.equal(error.message, `DUALEAI_TRUSTED_ROOTS_FILE ${words}`);
  assert.ok(!inspect(error, { showHidden: true }).includes(token));
  assert.deepEqual(platform.outer, []);
});

test("a public key that is no root is refused before anything is sent, and the repaired file is read at the next call", async (t: TestContext) => {
  const { publicKey } = generateKeyPairSync("x25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const path = await file("x25519.pem", publicKey);
  const fetch = t.mock.method(globalThis, "fetch");
  const options = { endpoint: platform.endpoint, token: platform.token, trustedRootsFile: path, logger: quiet };
  await using sdk = createSdk(options);
  await assert.rejects(sdk.libraries.list(), {
    name: "ConfigurationError",
    message: `"trustedRootsFile" names ${path}, which holds a root public key that is damaged, or of another kind.`,
  });
  // Neither the key GET nor the exchange of the token.
  assert.equal(fetch.mock.callCount(), 0);
  // No exchange starts: it would first ask the sign-in of a person for a credential.
  const getCredential = t.mock.fn(() => Promise.reject(new Error("not called")));
  const signIn = { signIn: { getCredential }, tenantId: "acme", agentId: "stock-desk" };
  await using person = createSdk({ ...signIn, endpoint: platform.endpoint, trustedRootsFile: path, logger: quiet });
  await assert.rejects(person.libraries.list(), { name: "ConfigurationError" });
  assert.equal(getCredential.mock.callCount(), 0);
  await writeFile(path, await readFile(platform.trustedRootsFile));
  assert.deepEqual(await sdk.libraries.list(), []);
});

test("a roots file is read at the first call, then kept: the next calls neither read it nor log it", async () => {
  const heard: string[] = [];
  const logger = { ...quiet, debug: (message: string) => heard.push(message) };
  const path = await file("roots.pem", await readFile(platform.trustedRootsFile, "utf8"));
  await using sdk = createSdk({ endpoint: platform.endpoint, token: platform.token, trustedRootsFile: path, logger });
  await sdk.libraries.list();
  await rm(path);
  assert.deepEqual(await sdk.libraries.list(), []);
  assert.deepEqual(heard, ["The SDK uses only the keys that these roots signed"]);
});

test("a key past its end date fails a try by the clock of this machine, and the next try passes once the key is new", async () => {
  const root = await readFile(platform.trustedRootsFile, "utf8");
  const trustedRootsFile = await file("both.pem", EXPIRED.root + root);
  await using sdk = quickSdk({ token: platform.token, endpoint: platform.endpoint, trustedRootsFile }, { attempts: 1 });
  serveKey(recordOf(EXPIRED.keyRecord));
  const error: unknown = await sdk.libraries.list().then(
    () => undefined,
    (refusal: unknown) => refusal,
  );
  assert.ok(error instanceof DualeAIConnectionError);
  assert.equal(error.retryable, true);
  assert.match(
    error.message,
    /^The key of https:\/\/platform\.test is past its end date, by the clock of this machine\. Check that clock\. Otherwise, the administrator of the installation must give the service a new key\. Your request was not sent\.$/,
  );
  assert.deepEqual(platform.received, []);
  // The service has a key of its root again.
  platform.intercept(() => undefined);
  assert.deepEqual(await sdk.libraries.list(), []);
});

test("a key in a form that this version cannot read, such as the one of an older service, ends the call", async () => {
  // The start of a record of an earlier version: its number, 3, comes before all that changed since.
  serveKey(new Uint8Array([...Buffer.from("HHKD"), 3]));
  const error = await firstCall({ trustedRootsFile: platform.trustedRootsFile });
  assert.ok(error instanceof ConfigurationError);
  assert.equal(error.retryable, false);
  assert.match(
    error.message,
    /^The key of https:\/\/platform\.test has a version or a type that this version of the SDK cannot read\./,
  );
  assert.deepEqual(platform.received, []);
});

test("a roots file needs a file system, which a page lacks", async () => {
  // In a process of its own, whose runtime has no module of Node.
  const script = `
    delete process.getBuiltinModule;
    const { createSdk } = await import("dualeai");
    const sdk = createSdk({ endpoint: "https://platform.test", token: "dualeai_test", trustedRootsFile: "roots.pem" });
    await sdk.libraries.list().catch((error) => console.log(error.name, error.message));
    await sdk.close();`;
  const args = "Bun" in globalThis ? ["-e", script] : ["--input-type=module", "-e", script];
  const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: new URL("..", import.meta.url) });
  assert.equal(stdout, 'ConfigurationError "trustedRootsFile" names a file, and this runtime has no file system.\n');
});

test("the encryption starts where the runtime lacks fromBase64(), as Node 24, and Buffer too, as an older browser", async () => {
  for (const names of [["Uint8Array.fromBase64"], ["Uint8Array.fromBase64", "globalThis.Buffer"]]) {
    // In a process of its own: the encryption starts once, and here it already runs.
    const script = `
      // Node needs Buffer to load its own fetch, which a browser has without it.
      void Response;
      ${names.map((name) => `delete ${name};`).join(" ")}
      // Its first request leaves once the encryption runs.
      globalThis.fetch = () => process.exit(console.log("sent"));
      const { createSdk } = await import("dualeai");
      await createSdk({ token: "dualeai_test" }).libraries.list().catch((error) => console.log(error.message));`;
    const args = "Bun" in globalThis ? ["-e", script] : ["--input-type=module", "-e", script];
    const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: new URL("..", import.meta.url) });
    assert.equal(stdout, "sent\n", `without ${names.join(" and ")}`);
  }
});
