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
// TODO: package.json pins @dualeai/hpke-http to one version, not a range: its JavaScript refuses the WebAssembly of any
// other version, and dist/ holds this one's. A range needs hpke-http to export its WebAssembly.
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
