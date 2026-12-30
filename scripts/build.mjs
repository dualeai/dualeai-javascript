// Builds dist/: the compiled source, the version of package.json, the WebAssembly that encrypts each request, and the
// roots that the SDK trusts by default.
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
execFileSync("npx", ["tsc"], { stdio: "inherit" });

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
writeFileSync("dist/version.js", `export const VERSION = ${JSON.stringify(version)};\n`);

// The file travels inside JavaScript, so that a bundle of one file still finds it. Workers do not compile
// WebAssembly while they run: there it must arrive as an import, which the tool that deploys compiles.
// TODO: dist/ holds the WebAssembly of the @dualeai/hpke-http that built it, and hpke-http's JavaScript refuses that of
// any other version: an install that resolves another 5.x fails at initialize(). Needs hpke-http to export its
// WebAssembly, so that the SDK takes the one of the installed version.
// TODO: the SDK carries parts of hpke-http that it never runs: the server code in its WebAssembly, and the native
// add-ons that npm installs. Both need a change in hpke-http.
const wasm = "node_modules/@dualeai/hpke-http/_wasm/browser/hpke_http_wasm_bg.wasm";
copyFileSync(wasm, "dist/hpke.wasm");
writeFileSync("dist/wasm-workerd.js", 'import wasm from "./hpke.wasm";\nexport default wasm;\n');
writeFileSync(
  "dist/wasm-inline.js",
  `const text = atob("${readFileSync(wasm).toString("base64")}");\n` +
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
