// Opens tests/browser/page.html in the Chrome and the Safari of this computer. There, a person signs in and asks with the
// built SDK. The page sends back what it read, so nothing drives the browser. A page reads no file: its module of
// Duale AI's roots holds the root of the test platform instead.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHIPPED_ROOT_MODULE, startPlatform } from "../tests/support/platform.ts";

const platform = await startPlatform();
platform.on("http-bridge", "POST", /\/agents\/stock-desk\/tasks$/, () => ({ status: 202 }));
const result = { completion: null, validated_data: { units: 3 } };
const event = JSON.stringify({ type: "task.completed", timestamp: "2026-12-27T12:00:00Z", result });
platform.on("http-bridge", "GET", /\/agents\/stock-desk\/tasks\//, () => ({
  events: [`id: 1\nevent: task.completed\ndata: ${event}\n\n`],
}));

let seen;
platform.intercept(({ url, method, body }) => {
  const { hostname, pathname } = new URL(url);
  if (hostname !== "page.test") return undefined;
  if (method === "POST") {
    seen.resolve(JSON.parse(Buffer.from(body).toString()));
    return { status: 204 };
  }
  const type = pathname.endsWith(".html") ? "text/html" : "text/javascript";
  const file = pathname === "/root.js" ? SHIPPED_ROOT_MODULE : readFileSync(`.${pathname}`, "utf8");
  return { status: 200, headers: { "content-type": type }, body: file };
});

async function check(name, open) {
  seen = Promise.withResolvers();
  const close = open(`${platform.address}/page.test/tests/browser/page.html`);
  try {
    assert.deepEqual(await seen.promise, { units: 3 });
    console.log(`${name}: ok`);
  } finally {
    await close?.();
  }
}

try {
  await check("Chrome", (page) => {
    const profile = mkdtempSync(join(tmpdir(), "dualeai-"));
    const options = ["--headless=new", "--no-first-run", "--use-mock-keychain", `--user-data-dir=${profile}`];
    const executable = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    const chrome = spawn(executable, [...options, page], { stdio: "ignore" });
    const closed = once(chrome, "close");
    return async () => {
      chrome.kill();
      await closed;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    };
  });
  // In the background, in the window that is there. The page closes itself.
  await check("Safari", (page) => {
    execFileSync("open", ["-g", "-a", "Safari", page]);
  });
} finally {
  await platform.stop();
}
