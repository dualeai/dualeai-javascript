// Builds dist/: the compiled source, the version of package.json, the library that encrypts each request, the roots that
// the SDK trusts by default, and the thread of the hosts.
import { execFileSync } from "node:child_process";
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

rmSync("dist", { recursive: true, force: true });
execFileSync(process.execPath, ["node_modules/typescript/bin/tsc"], { stdio: "inherit" });

// esbuild, which also bundles for Wrangler, takes Zod whole for `import { z }`, with its messages in every language. For
// `import * as z` it takes only the parts that the SDK uses. It would also keep every generated schema, read or not, since
// it cannot know that the calls that build one do nothing else: a function around them, marked `@__PURE__`, says so.
for (const file of readdirSync("dist", { recursive: true })) {
  if (!file.endsWith(".js")) continue;
  let text = readFileSync(`dist/${file}`, "utf8").replace('import { z } from "zod";', 'import * as z from "zod";');
  if (file.endsWith(".zod.js")) {
    // Each schema is one expression: its statement ends at the first ";" that closes a line.
    text = text.replace(/^(export const \w+ =) ([^]+?);$/gm, "$1 /* @__PURE__ */ (() => ($2))();");
  }
  writeFileSync(`dist/${file}`, text);
}

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
writeFileSync("dist/version.js", `export const VERSION = ${JSON.stringify(version)};\n`);

// The browser form of the library runs in every runtime. The SDK ships a copy of it, and not a dependency: the library
// does not export its WebAssembly, which Workers must import, and its JavaScript refuses the WebAssembly of any other
// version. An install then takes no native add-on. The cost: a repair of the library reaches a customer only with a new
// version of the SDK. The folders stay as the library has them, because its files name each other.
// TODO: the SDK carries a part of the library that it never runs, its server. Leaving it out needs a change in the library.
// TODO: the SBOM of a release leaves this library out, because its step in .github/workflows/release.yml deletes the
// development dependencies. Move the library to "dependencies" there first.
const library = "node_modules/@dualeai/hpke-http";
for (const folder of ["dist", "_wasm"]) {
  cpSync(`${library}/${folder}`, `dist/hpke-http/${folder}`, {
    recursive: true,
    filter: (file) => !file.endsWith(".d.ts") && !file.endsWith("/node.js"),
  });
}

// The WebAssembly travels inside JavaScript too, so that a bundle of one file still finds it. Workers do not compile
// WebAssembly while they run: there it must arrive as an import, which the tool that deploys compiles. Each form is a
// function, so that the import of the package alone decodes nothing.
const wasm = "hpke-http/_wasm/browser/hpke_http_wasm_bg.wasm";
writeFileSync("dist/wasm-workerd.js", `import wasm from "./${wasm}";\nexport default () => wasm;\n`);
writeFileSync(
  "dist/wasm-inline.js",
  `// Node 24 and older browsers lack the first one, and no browser has the second one.
const bytesOf = (text) =>
  Uint8Array.fromBase64?.(text) ??
  globalThis.Buffer?.from(text, "base64") ??
  Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
// An argument, since the minifier of Bun writes a constant text again wherever it is read. Nothing enforces this.
export default () => bytesOf("${readFileSync(`dist/${wasm}`).toString("base64")}");
`,
);

// Inside JavaScript too, so that a bundle of one file still finds them. PEM public key blocks and nothing else,
// since all that the file holds ships to every customer. Whether each key is a root, the encryption says at run time.
const roots = readFileSync("resources/trusted_roots.pem", "utf8");
if (!/^(?:-----BEGIN PUBLIC KEY-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END PUBLIC KEY-----\r?\n)+$/.test(roots)) {
  throw new Error("resources/trusted_roots.pem must hold PEM public key blocks and nothing else.");
}
writeFileSync("dist/shipped-roots.js", `export default ${JSON.stringify(roots)};\n`);

// The thread that holds the connections of the hosts travels as one text too: a tool that bundles the code of a developer
// would leave its file behind. The process hands it the WebAssembly, which the package then holds once.
const { outputFiles } = await build({
  entryPoints: ["dist/tools/thread.js"],
  bundle: true,
  write: false,
  format: "cjs",
  target: "node24",
  minify: true,
  // The library asks for its address only to find a WebAssembly that nobody gave it.
  logOverride: { "empty-import-meta": "silent" },
  banner: { js: `/*! Parts of Zod.\n\n${readFileSync("node_modules/zod/LICENSE", "utf8")}*/` },
  plugins: [
    {
      name: "wasm-of-the-process",
      setup({ onResolve, onLoad }) {
        onResolve({ filter: /^#wasm$/ }, () => ({ path: "wasm", namespace: "thread" }));
        onLoad({ filter: /.*/, namespace: "thread" }, () => ({
          contents: 'export default () => process.getBuiltinModule("node:worker_threads").workerData.wasm;',
        }));
      },
    },
  ],
});
writeFileSync("dist/thread-inline.js", `export default ${JSON.stringify(outputFiles[0].text)};\n`);
writeFileSync("dist/thread-none.js", 'export default "";\n');
