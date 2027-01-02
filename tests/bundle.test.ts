import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build, type BuildOptions } from "esbuild";

/** What a tool of a developer makes of `contents` and of the package: one file. */
async function bundleOf(contents: string, options: BuildOptions): Promise<string> {
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
    bundle: true,
    format: "esm",
    ...options,
    write: false,
  });
  return outputFiles[0]?.text ?? "";
}

test("a bundle holds no generated schema that nothing in it reads", async () => {
  const text = await bundleOf('export { createSdk } from "dualeai";', {});
  const schemas = Array.from(text.matchAll(/^var (\w+Schema) = /gm), ([, name]) => name);
  assert.ok(schemas.length > 0);
  const unread = schemas.filter((name) => text.match(new RegExp(`\\b${name}\\b`, "g"))?.length === 1);
  assert.deepEqual(unread, []);
});

test("a bundle for Workers starts the encryption from the compiled module that Workers give", async () => {
  const contents = `
    import { createSdk } from "dualeai";
    // Its first request leaves once the encryption runs.
    globalThis.fetch = () => process.exit(console.log("sent"));
    createSdk({ token: "dualeai_test" }).libraries.list().catch((error) => console.log(error.message));`;
  const text = await bundleOf(contents, {
    conditions: ["workerd"],
    plugins: [
      {
        name: "workers",
        setup(tool) {
          // https://developers.cloudflare.com/workers/runtime-apis/webassembly/javascript/
          tool.onLoad({ filter: /\.wasm$/ }, async ({ path }) => ({
            contents: `export default new WebAssembly.Module(Uint8Array.from(atob("${await readFile(path, "base64")}"), (one) => one.charCodeAt(0)));`,
          }));
        },
      },
    ],
  });
  const running = promisify(execFile)(
    process.execPath,
    "Bun" in globalThis ? ["run", "-"] : ["--input-type=module", "-"],
  );
  running.child.stdin?.end(text);
  assert.equal((await running).stdout, "sent\n");
});
