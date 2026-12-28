// Installs the archive alone in an empty project, as a customer does, and uses it on Node and on Bun.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const archive = resolve(process.argv[2]);
const project = mkdtempSync(join(tmpdir(), "dualeai-"));
const run = (command, ...args) => execFileSync(command, args, { cwd: project, stdio: "inherit" });

try {
  writeFileSync(join(project, "package.json"), "{}");
  writeFileSync(
    join(project, "customer.cjs"),
    `const assert = require("node:assert/strict");
const { VERSION } = require("dualeai");
const { createMockSdk } = require("dualeai/testing");

createMockSdk(() => "Acme")
  .ask("Recommend one supplier.")
  .then((task) => task.result())
  .then((supplier) => {
    assert.equal(supplier, "Acme");
    assert.equal(VERSION, require("./node_modules/dualeai/package.json").version);
  });
`,
  );
  run("npm", "install", "--no-audit", "--no-fund", archive);
  run("node", "customer.cjs");
  run("bun", "customer.cjs");
} finally {
  rmSync(project, { recursive: true, force: true });
}
