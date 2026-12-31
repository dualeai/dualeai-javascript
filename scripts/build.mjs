// Builds dist/: the compiled source, the version of package.json, the library that encrypts each request, and the roots
// that the SDK trusts by default.
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
execFileSync("npx", ["tsc"], { stdio: "inherit" });

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
writeFileSync("dist/version.js", `export const VERSION = ${JSON.stringify(version)};\n`);

// The browser form of the library runs in every runtime. The SDK ships a copy of it, and not a dependency: the library
// does not export its WebAssembly, which Workers must import, and its JavaScript refuses the WebAssembly of any other
// version. An install then takes no native add-on. The cost: a repair of the library reaches a customer only with a new
// version of the SDK. The folders stay as the library has them, because its files name each other.
// TODO: the locked library sends no request body on Bun, Deno and Workers. Lock a version that does before a release.
// TODO: the SDK carries parts of the library that it never runs: its server and its sockets. Leaving them out needs a
// change in the library.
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
// WebAssembly while they run: there it must arrive as an import, which the tool that deploys compiles.
const wasm = "hpke-http/_wasm/browser/hpke_http_wasm_bg.wasm";
writeFileSync("dist/wasm-workerd.js", `import wasm from "./${wasm}";\nexport default wasm;\n`);
writeFileSync(
  "dist/wasm-inline.js",
  `const text = atob("${readFileSync(`dist/${wasm}`).toString("base64")}");\n` +
    "const wasm = new Uint8Array(text.length);\n" +
    "for (let i = 0; i < text.length; i += 1) wasm[i] = text.charCodeAt(i);\n" +
    "export default wasm;\n",
);

// Inside JavaScript too, so that a bundle of one file still finds them. PEM public key blocks and nothing else,
// since all that the file holds ships to every customer. Whether each key is a root, the encryption says at run time.
const roots = readFileSync("resources/trusted_roots.pem", "utf8");
if (!/^(?:-----BEGIN PUBLIC KEY-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END PUBLIC KEY-----\r?\n)+$/.test(roots)) {
  throw new Error("resources/trusted_roots.pem must hold PEM public key blocks and nothing else.");
}
writeFileSync("dist/shipped-roots.js", `export default ${JSON.stringify(roots)};\n`);
