// Installs the archive alone in an empty project, as a customer does, and delegates a Task with it on Node and on Bun: one
// to the test platform, through the encryption that the archive carries, and one to the mock.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { block, completed } from "../tests/support/live-task.ts";
import { startPlatform } from "../tests/support/platform.ts";

const archive = resolve(process.argv[2]);
const project = mkdtempSync(join(tmpdir(), "dualeai-"));
const platform = await startPlatform();
platform.on("http-bridge", "POST", /\/agents\/stock-desk\/tasks$/, () => ({ status: 202 }));
platform.on("http-bridge", "GET", /\/agents\/stock-desk\/tasks\//, () => ({
  events: [block(completed("Acme", null), 0)],
}));

const settings = {
  DUALEAI_ENDPOINT: platform.endpoint,
  DUALEAI_TOKEN: platform.token,
  DUALEAI_TRUSTED_ROOTS_FILE: platform.trustedRootsFile,
  PLATFORM: platform.address,
};
// Not `execFileSync`: this process also answers for the platform.
async function run(command, ...args) {
  const env = { ...process.env, ...settings };
  const [status] = await once(spawn(command, args, { cwd: project, env, stdio: "inherit" }), "close");
  assert.equal(status, 0, `${command} ${args.join(" ")}`);
}

try {
  writeFileSync(join(project, "package.json"), "{}");
  writeFileSync(
    join(project, "customer.cjs"),
    `const assert = require("node:assert/strict");
const { createSdk, VERSION } = require("dualeai");
const { createMockSdk } = require("dualeai/testing");
const { z } = require("zod");

// The platform is on this computer: it reads https://platform.test/… as /platform.test/…
const realFetch = fetch;
globalThis.fetch = (url, init) => realFetch(String(url).replace("https:/", process.env.PLATFORM), init);

async function main() {
  assert.equal(VERSION, require("./node_modules/dualeai/package.json").version);
  for (const sdk of [createSdk(), createMockSdk(() => "Acme")]) {
    const task = await sdk.ask("Recommend one supplier.");
    assert.equal(await task.result(), "Acme");
    await sdk.close();
  }
  // The thread that serves Tools starts from the archive too. Nothing listens at this address.
  const warn = (line) => {
    assert.match(line, /^Duale AI cannot be reached at https:.+ Trying again\\.$/);
    process.exit();
  };
  const logger = { debug() {}, info() {}, warn, error: assert.fail };
  const sdk = createSdk({ endpoint: "https://127.0.0.1:65535", logger });
  const tool = { name: "ping", description: "Answer.", inputSchema: z.object({}), timeoutMs: 1_000 };
  sdk.tool(tool, () => "pong");
  await sdk.serveTools();
}
main();
`,
  );
  await run("npm", "install", "--no-audit", "--no-fund", archive);
  assert.ok(!existsSync(join(project, "node_modules/@dualeai")), "the archive carries its encryption");
  for (const runtime of ["node", "bun"]) {
    platform.received.length = 0;
    await run(runtime, "customer.cjs");
    assert.equal(platform.received[0]?.body.objective, "Recommend one supplier.");
  }
  // Nothing here runs Workers. This finds a file that the archive lacks for it.
  await run("bun", "build", "customer.cjs", "--target=browser", "--conditions=workerd", "--outdir=workers");
} finally {
  rmSync(project, { recursive: true, force: true });
  await platform.stop();
}
