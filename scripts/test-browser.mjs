// Opens tests/browser/page.html in the Chrome and the Safari of this computer. There, a person signs in and asks with the
// built SDK, bundled for a page as a customer does. The page sends back what it read, so nothing drives the browser. A
// page reads no file: its module of Duale AI's roots holds the root of the test platform instead.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { block, completed } from "../tests/support/live-task.ts";
import { SHIPPED_ROOT_MODULE, startPlatform } from "../tests/support/platform.ts";

const page = readFileSync("tests/browser/page.html", "utf8");
const platform = await startPlatform();
platform.on("http-bridge", "POST", /\/agents\/stock-desk\/tasks$/, () => ({ status: 202 }));
platform.on("http-bridge", "GET", /\/agents\/stock-desk\/tasks\//, () => ({
  events: [block(completed(null, { units: 3 }), 0)],
}));

const { outputFiles } = await build({
  stdin: { contents: 'export { createSdk } from "dualeai";\nexport { z } from "zod";\n', resolveDir: "." },
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  plugins: [
    {
      name: "root-of-the-platform",
      setup({ onResolve, onLoad }) {
        onResolve({ filter: /^#shipped-roots$/ }, () => ({ path: "roots", namespace: "platform" }));
        onLoad({ filter: /.*/, namespace: "platform" }, () => ({ contents: SHIPPED_ROOT_MODULE }));
      },
    },
  ],
});

let seen;
platform.intercept(({ url, method, body }) => {
  const { hostname, pathname } = new URL(url);
  if (hostname !== "page.test") return undefined;
  if (method === "POST") {
    seen.resolve(JSON.parse(Buffer.from(body).toString()));
    return { status: 204 };
  }
  if (pathname === "/sdk.js") {
    return { status: 200, headers: { "content-type": "text/javascript" }, body: outputFiles[0].text };
  }
  return { status: 200, headers: { "content-type": "text/html" }, body: page };
});

async function check(name, open) {
  seen = Promise.withResolvers();
  const close = open(`${platform.address}/page.test/`);
  try {
    assert.deepEqual(await seen.promise, { units: 3 });
    console.log(`${name}: ok`);
  } finally {
    await close?.();
  }
}

try {
  await check("Chrome", (address) => {
    const profile = mkdtempSync(join(tmpdir(), "dualeai-"));
    const options = ["--headless=new", "--no-first-run", "--use-mock-keychain", `--user-data-dir=${profile}`];
    const executable = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    const chrome = spawn(executable, [...options, address], { stdio: "ignore" });
    const closed = once(chrome, "close");
    return async () => {
      chrome.kill();
      await closed;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    };
  });
  // In the background, in the window that is there. The page closes itself.
  await check("Safari", (address) => {
    execFileSync("open", ["-g", "-a", "Safari", address]);
  });
} finally {
  await platform.stop();
}
