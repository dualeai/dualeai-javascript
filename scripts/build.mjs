// Builds dist/: the compiled source, the version of package.json, and the WebAssembly that encrypts each request.
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
execFileSync("npx", ["tsc"], { stdio: "inherit" });

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
writeFileSync("dist/version.js", `export const VERSION = ${JSON.stringify(version)};\n`);

// The file travels inside JavaScript, so that a program bundled to one file still finds it. Workers do not compile
// WebAssembly while they run: there it must arrive as an import, which the tool that deploys compiles.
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
