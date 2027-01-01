// What only a real process shows: the thread of the connection, the signals, the end of the process, and the network that
// its environment describes.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startThread } from "../dist/runtime.js";
import { type HostProcess, isBun, Site } from "./support/host-process.ts";
import { completed, LiveTask } from "./support/live-task.ts";
import { nowhere, TASKS } from "./support/platform.ts";
import { LONG, until } from "./support/shared.ts";
import type { ToolCall } from "./support/tool-calls.ts";

let site: Site;
beforeEach(async () => {
  site = await Site.start();
});
afterEach(async () => {
  await site.stop();
});

const call = (tool: string, amount: number): ToolCall =>
  site.platform.toolCalls.call("order-1042", { tool, input: { amount } });
/** The host is ready for calls. */
async function ready(host: HostProcess): Promise<void> {
  await until(() => site.platform.toolCalls.registrations.length > 0 || saysNo(host));
}
/** With its connection: the next call goes to the next host. */
async function assertEnded(host: HostProcess, code: number): Promise<void> {
  assert.equal(await host.ended, code);
  await until(() => site.platform.toolCalls.links.length === 0);
}
/** One more call shows it: a connection that the host gave up still brings what had left before. */
async function assertKept(): Promise<void> {
  await call("write", 1).result();
  assert.equal(site.platform.toolCalls.opened, 1);
}
/** The thread of the connection passed on to the functions all that it was told so far. */
async function passedOn(): Promise<void> {
  const { toolCalls } = site.platform;
  const { length } = toolCalls.said("heartbeat");
  toolCalls.links[0]?.say({ type: "heartbeat_request" });
  await until(() => toolCalls.said("heartbeat").length > length);
}
/** Without a reason to wait for: the test then shows what the process wrote. */
function saysNo({ lines }: HostProcess): boolean {
  const wrong = lines.find((line) => /Error/.test(line));
  if (wrong !== undefined) assert.fail(lines.join("\n"));
  return false;
}

test("a function that keeps its thread busy never silences its host", LONG, async () => {
  const { toolCalls } = site.platform;
  const host = site.run({ work: "serve", waits: { busyMs: 100, muteMs: 300 } });
  await ready(host);
  const busy = call("compute", 1);
  // The offer that came, and no other one: its functions would only wait.
  await until(() => toolCalls.said("slots").at(-1)?.offers_allowed === 1);
  const { length } = toolCalls.said("heartbeat");
  await until(() => toolCalls.said("heartbeat").length > length + 2);
  assert.deepEqual(toolCalls.said("heartbeat").at(-1)?.runs, [{ tool_call_id: busy.id, run: 1 }]);
  site.release(1);
  assert.deepEqual(await busy.result(), { type: "success", output: "computed" });
  assert.equal(toolCalls.opened, 1);
});

test(
  "a function never starts once its call is over, also when another one held their thread meanwhile",
  LONG,
  async () => {
    const { toolCalls } = site.platform;
    const host = site.run({ work: "serve", waits: { busyMs: 60_000 } });
    await ready(host);
    // Duale AI says when each one starts.
    toolCalls.lose("start", 4);
    const [first, busy, ended] = [call("compute", 1), call("compute", 2), call("wait", 1)];
    const limitMs = 300;
    const late = toolCalls.call("order-1042", { tool: "wait", input: { amount: 2 }, limitMs });
    await until(() => [first, busy, ended, late].every(({ isConfirmed }) => isConfirmed));
    const start = ({ id }: ToolCall): void => {
      toolCalls.links[0]?.say({ type: "start", tool_call_id: id, run: 1 });
    };
    start(first);
    await until(() => host.lines.includes("computing 1"));
    for (const one of [busy, ended, late]) start(one);
    await passedOn();
    // Their thread hears the three together, then the second one holds it.
    site.release(1);
    await until(() => host.lines.includes("computing 2"));
    ended.stop("task_ended");
    await passedOn();
    await delay(limitMs);
    site.release(2);
    assert.equal((await busy.result())?.type, "success");
    await call("wait", 3).result();
    assert.deepEqual(
      host.lines.filter((line) => line.startsWith("waiting")),
      ["waiting 3 ms"],
    );
    assert.ok(
      host.lines.some((line) => line.startsWith('"wait" was not started: its time limit of 0.3 s had passed. ')),
    );
  },
);

test(
  "a host that is cut while a function keeps its thread busy comes back meanwhile, without a free slot",
  LONG,
  async () => {
    const { toolCalls } = site.platform;
    const host = site.run({ work: "serve", waits: { busyMs: 100, muteMs: 300, backBusyMs: [0, 0] } });
    await ready(host);
    const busy = call("compute", 1);
    const allowed = (): number | undefined => toolCalls.said("slots").at(-1)?.offers_allowed;
    await until(() => allowed() === 1);
    toolCalls.cut();
    await until(() => toolCalls.log.some(({ link, message }) => link === 2 && message.type === "slots"));
    assert.equal(allowed(), 0);
    site.release(1);
    assert.deepEqual(await busy.result(), { type: "success", output: "computed" });
    // The thread answers again.
    await until(() => allowed() === 100);
  },
);

test("an offer that a busy thread did not hear is over with its connection", LONG, async () => {
  const { toolCalls } = site.platform;
  const host = site.run({ work: "serve", waits: { busyMs: 60_000, muteMs: 60_000, backBusyMs: [0, 1] } });
  await ready(host);
  const busy = call("compute", 1);
  // An offer that comes before the function starts is heard.
  await until(() => host.lines.includes("computing 1"));
  const crossed = call("wait", 1);
  await passedOn();
  toolCalls.cut();
  await until(() => toolCalls.registrations.length > 0);
  site.release(1);
  assert.deepEqual(await busy.result(), { type: "success", output: "computed" });
  await call("wait", 2).result();
  assert.deepEqual([crossed.isConfirmed, crossed.results], [false, []]);
  assert.ok(!host.lines.includes("waiting 1 ms"));
  // It keeps no slot: the one offer that came here, and all of them.
  await until(() => toolCalls.said("slots").at(-1)?.offers_allowed === 101);
});

test(
  "a signal lets the calls end, gives the longer ones back, and ends the process without an error",
  LONG,
  async () => {
    const host = site.run({ work: "serve", waits: { stopMs: 1_100 } });
    await ready(host);
    const calls = [call("wait", 600), call("wait", 60_000), call("never", 0)] as const;
    const started = ["waiting 600 ms", "waiting 60000 ms", "never ends"];
    await until(() => started.every((line) => host.lines.includes(line)));
    host.kill("SIGTERM");
    assert.equal(await host.ended, 0);
    assert.deepEqual(
      calls.map(({ results }) => results),
      [
        [{ type: "success", output: "waited" }],
        [{ type: "release", may_have_acted: true }],
        [{ type: "release", may_have_acted: true }],
      ],
    );
    assert.ok(host.lines.includes("Stopping: 3 calls still run, 1.1 s at most."), host.lines.join("\n"));
    // Whoever looks for the first run of a call finds it here.
    const released = ["wait", "never"].map((tool, index) => {
      const whose = `(service_account:web-shop, Task order-1042, call ${calls[index + 1]?.id})`;
      return `"${tool}" released the call: this host stops. ${whose}`;
    });
    assert.deepEqual(
      host.lines.filter((line) => line.includes(" released the call: ")),
      released,
    );
    assert.equal(host.lines.at(-1), "serveTools() returned");
  },
);

test(
  "a process that stops says goodbye, also when a call still runs, or when it ends itself just after",
  LONG,
  async () => {
    const { toolCalls } = site.platform;
    for (const work of ["serve", "exit"] as const) {
      const before = toolCalls.log.length;
      const host = site.run({ work, waits: { stopMs: 100 } });
      await ready(host);
      if (work === "serve") {
        call("never", 0);
        await until(() => host.lines.includes("never ends"));
      }
      host.kill("SIGTERM");
      await assertEnded(host, 0);
      const said = toolCalls.log.slice(before).map(({ message }) => message);
      assert.ok(said.some((message) => message.type === "slots" && message.stopping));
      assert.ok(said.some(({ type }) => type === "unregister"));
      assert.deepEqual(said.at(-1), { type: "ended", code: 1000 });
    }
  },
);

test("a second signal ends the process at once, with the code of the signal", LONG, async () => {
  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const) {
    const host = site.run({ work: "serve", waits: { stopMs: 60_000 } });
    await ready(host);
    call("never", 0);
    // The host gives back a call whose function has not started.
    await until(() => host.lines.includes("never ends"));
    host.kill(signal);
    await until(() => host.lines.some((line) => line.startsWith("Stopping: 1 call still runs, ")));
    host.kill(signal);
    await assertEnded(host, code);
  }
});

test(
  "a process that only asks ends by itself once its Task has ended, whatever a function still waits for",
  LONG,
  async () => {
    const task = new LiveTask();
    site.platform.on("http-bridge", "POST", TASKS, () => ({ status: 202 }));
    site.platform.on("http-bridge", "GET", `${TASKS}/order-1042`, () => task.answer);
    const host = site.run({ work: "ask", waits: {} });
    await ready(host);
    assert.deepEqual(await call("wait", 1).result(), { type: "success", output: "waited" });
    call("never", 1);
    await until(() => host.lines.includes("never ends"));
    task.send(completed("Done.", null));
    site.platform.toolCalls.end("order-1042");
    assert.equal(await host.ended, 0);
    assert.deepEqual(host.lines, ["waiting 1 ms", "never ends", "The result: Done."]);
    // The same Task again, as after a crash.
    const later = site.run({ work: "ask", waits: {} });
    assert.equal(await later.ended, 0);
    assert.deepEqual(later.lines, ["The result: Done."]);
  },
);

test("a host that serves after a Task of its own goes on, though that Task let the process end", LONG, async () => {
  const { toolCalls } = site.platform;
  const task = new LiveTask();
  site.platform.on("http-bridge", "POST", TASKS, () => ({ status: 202 }));
  site.platform.on("http-bridge", "GET", `${TASKS}/order-1042`, () => task.answer);
  const host = site.run({ work: "later", waits: {} });
  await ready(host);
  const [own] = toolCalls.registrations;
  task.send(completed("Done.", null));
  toolCalls.end("order-1042");
  await until(() => toolCalls.registrations.some((one) => one !== own) || saysNo(host));
  // Time for a process that nothing keeps to end.
  await delay(300);
  assert.deepEqual(await Promise.race([call("wait", 1).result(), host.ended]), { type: "success", output: "waited" });
  assert.equal(toolCalls.opened, 1);
});

test("a process that reads no result ends by itself too, once its Task has ended", LONG, async () => {
  site.platform.on("http-bridge", "POST", TASKS, () => ({ status: 202 }));
  const host = site.run({ work: "send", waits: {} });
  await ready(host);
  assert.deepEqual(await call("wait", 1).result(), { type: "success", output: "waited" });
  site.platform.toolCalls.end("order-1042");
  assert.equal(await host.ended, 0);
  assert.deepEqual(host.lines, ["waiting 1 ms"]);
});

test(
  "the thread of the connection starts whatever the process was started with, and loads nothing twice",
  LONG,
  async () => {
    const preload = new URL("./processes/preload.ts", import.meta.url);
    const host = isBun
      ? site.run({ work: "serve", waits: {} }, {}, ["--preload", fileURLToPath(preload), "--smol"])
      : site.run({ work: "serve", waits: {} }, { NODE_OPTIONS: `--import ${preload.href}` }, [
          // A thread refuses both.
          "--max-old-space-size=500",
          "--title=desk",
        ]);
    await ready(host);
    await call("wait", 1).result();
    assert.deepEqual(
      host.lines.filter((line) => line === "preloaded"),
      ["preloaded"],
    );
  },
);

test(
  "one thread holds one connection for each token of a process, with the roots that each SDK trusts, and another thread takes its place",
  LONG,
  async () => {
    const { toolCalls } = site.platform;
    const tokens = ["stock-desk", "invoice-desk", "contract-desk"].map((id) => site.platform.tokenOf(id)).join(" ");
    const host = site.run({ work: "tokens", waits: {} }, { TOKENS: tokens });
    const said = (): string[] => host.lines.filter((line) => /threads?$|^The thread/.test(line));
    const answered = async (agentId: string): Promise<void> => {
      await until(() => toolCalls.registrations.some(({ agent_id }) => agent_id === agentId) || saysNo(host));
      const result = await toolCalls.call("order-1042", { agentId }).result();
      assert.deepEqual(result, { type: "success", output: "3 units" });
    };
    // In the order of `processes/tokens.ts`.
    for (const agentId of ["stock-desk", "invoice-desk", "archive-desk"]) await answered(agentId);
    assert.equal(toolCalls.opened, 2);
    assert.ok(host.lines.some((line) => line.includes(" is signed by none of the roots that the SDK trusts (")));
    // The first token comes back after another one: its host was forgotten meanwhile, and it has a new one.
    for (const agentId of ["contract-desk", "stock-desk"]) await answered(agentId);
    assert.equal(new Set(toolCalls.said("hello").map(({ process_id }) => process_id)).size, 4);
    await until(() => said().length > 0);
    assert.equal(said()[0], "1 thread");
    await answered("report-desk");
    assert.equal(await host.ended, 0);
    const ended = "The thread that holds the connection to Duale AI ended.";
    assert.deepEqual(said().slice(1), [ended, ended, ended, "2 threads"]);
  },
);

test(
  "a function that outlives the thread of the connection ends for the reason that serveTools() throws",
  LONG,
  async () => {
    const { toolCalls } = site.platform;
    const host = site.run({ work: "serve", waits: { stopMs: 100 } });
    await ready(host);
    toolCalls.lose("receipt");
    // Nobody knows whether this result counted: no line speaks of it.
    await call("wait", 1).result();
    const { id } = call("outlive", 0);
    assert.equal(await host.ended, 1);
    const why = "The thread that holds the connection to Duale AI ended.";
    assert.ok(host.lines.includes(`DualeAIError: ${why}`), host.lines.join("\n"));
    assert.deepEqual(
      host.lines.filter((line) => line.includes(" ended after ")).map((line) => line.replace(/\d+\.\d s/, "… s")),
      [`"outlive" ended after … s, for nothing: ${why} (service_account:web-shop, Task order-1042, call ${id})`],
    );
  },
);

test(
  "the end of the thread of the connection is told once for the Tasks of ask(), which throws nothing",
  LONG,
  async () => {
    const task = new LiveTask();
    site.platform.on("http-bridge", "POST", TASKS, () => ({ status: 202 }));
    site.platform.on("http-bridge", "GET", `${TASKS}/order-1042`, () => task.answer);
    site.platform.on("http-bridge", "GET", `${TASKS}/order-1043`, () => new LiveTask().answer);
    const host = site.run({ work: "asks", waits: { stopMs: 100 } });
    await until(() => site.platform.toolCalls.registrations.length === 2 || saysNo(host));
    call("outlive", 0);
    await until(() => host.lines.some((line) => line.startsWith('"outlive" ended after ')));
    task.send(completed("Done.", null));
    assert.equal(await host.ended, 0);
    const told = host.lines.filter((line) =>
      line.startsWith("The thread that holds the connection to Duale AI ended."),
    );
    const written = host.lines.join("\n");
    assert.equal(told.length, 1, written);
    // With what the thread threw, for whoever repairs it.
    assert.match(written, /TypeError/);
  },
);

// On a slow line, some 0.6 s pass between a heartbeat behind pieces of results and its answer. No other heartbeat leaves
// meanwhile: its answer would hide a wait that is too short.
const SLOW = { work: "serve", waits: { busyMs: 800, deadMs: 400, deadLargeMs: 1_500 } } as const;

test("a large result passes on a slow line, and its host stays known", LONG, async () => {
  const DUALEAI_ENDPOINT = await site.slowLine(300_000);
  // The whole result takes 2.5 s: a heartbeat behind it would come too late.
  const host = site.run(SLOW, { DUALEAI_ENDPOINT });
  await ready(host);
  const large = await call("write", 1_000_000).result();
  assert.ok(large?.type === "success");
  assert.equal(large.output.length, 1_000_000);
  await assertKept();
});

test("many small results pass on a slow line as one large result does", LONG, async () => {
  const { toolCalls } = site.platform;
  // A receipt can take its time. Then only the answers to the heartbeats show that the connection works.
  toolCalls.lose("receipt", Number.POSITIVE_INFINITY);
  const DUALEAI_ENDPOINT = await site.slowLine(400_000);
  // All of them take 3 s: a heartbeat behind them would come too late.
  const host = site.run(SLOW, { DUALEAI_ENDPOINT });
  await ready(host);
  const results = await Promise.all(Array.from({ length: 24 }, () => call("write", 50_000).result()));
  assert.ok(results.every((result) => result?.type === "success"));
  await assertKept();
});

// Too little leaves for the heartbeat that comes with large results: the next one comes 0.1 s later, and waits for some 1 s.
const BEHIND = { work: "serve", waits: { busyMs: 100, deadMs: 500, deadLargeMs: 5_000 } } as const;

test("an ordinary heartbeat behind results on a slow line has the time to be answered", LONG, async () => {
  const DUALEAI_ENDPOINT = await site.slowLine(150_000);
  const host = site.run(BEHIND, { DUALEAI_ENDPOINT });
  await ready(host);
  const large = await call("write", 240_000).result();
  assert.equal(large?.type, "success");
  await assertKept();
  // A receipt can take its time: it would show that the connection works.
  site.platform.toolCalls.lose("receipt", Number.POSITIVE_INFINITY);
  const small = await Promise.all(Array.from({ length: 5 }, () => call("write", 48_000).result()));
  assert.ok(small.every((result) => result?.type === "success"));
  await assertKept();
});

test("an ordinary heartbeat behind Tools on a slow line has the time to be answered", LONG, async () => {
  const DUALEAI_ENDPOINT = await site.slowLine(120_000);
  const host = site.run({ ...BEHIND, hasLargeTools: true }, { DUALEAI_ENDPOINT });
  await ready(host);
  await assertKept();
});

test(
  "the connection passes through the proxy that the environment names, and no line says its password",
  LONG,
  async () => {
    const proxy = await site.proxy("desk:right-word");
    const address = (word: string): string => `http://desk:${word}@127.0.0.1:${proxy.port}`;

    // Nobody listens there: only the proxy leads to Duale AI.
    const DUALEAI_ENDPOINT = await nowhere();
    const through = site.run({ work: "serve", waits: {} }, { HTTPS_PROXY: address("right-word"), DUALEAI_ENDPOINT });
    await ready(through);
    await call("wait", 1).result();
    assert.deepEqual(new Set(proxy.asked), new Set([DUALEAI_ENDPOINT.slice("https://".length)]));
    through.kill("SIGTERM");
    await assertEnded(through, 0);

    const refused = site.run({ work: "serve", waits: {} }, { HTTPS_PROXY: address("wrong-word") });
    await until(() => refused.lines.some((line) => line.endsWith(" Trying again.")));
    assert.doesNotMatch([...through.lines, ...refused.lines].join("\n"), /-word/);

    proxy.asked.length = 0;
    const direct = site.run(
      { work: "serve", waits: {} },
      { HTTPS_PROXY: address("wrong-word"), NO_PROXY: "example.com, 127.0.0.1,localhost" },
    );
    await ready(direct);
    assert.deepEqual(proxy.asked, []);
  },
);

if (!isBun) {
  test("the permissions of Node that refuse a thread are named", async () => {
    const host = site.run({ work: "serve", waits: {} }, {}, ["--permission", "--allow-fs-read=*"]);
    assert.equal(await host.ended, 1);
    const line =
      "ConfigurationError: SDK Tools need a thread of their own, which the permissions of Node refuse. Beside --permission, give --allow-worker, --allow-fs-read for the files of your process, and, from Node 25, --allow-net.";
    assert.ok(host.lines.includes(line), host.lines.join("\n"));
  });

  test("the flags of Node that change the network reach the thread of the connection, and no other one does", async () => {
    // Read in the thread: what they change depends on the names and the authorities of each machine.
    const { env, execArgv } = process;
    env["NODE_OPTIONS"] = "--dns-result-order=ipv6first --no-warnings";
    process.execArgv = ["--title=desk", "--use-system-ca", "--no-network-family-autoselection"];
    const flags: string[] = [];
    startThread("throw process.execArgv;", {}).on("error", (thrown) => flags.push(...(thrown as string[])));
    delete env["NODE_OPTIONS"];
    process.execArgv = execArgv;
    await until(() => flags.length > 0);
    assert.deepEqual(flags, ["--dns-result-order=ipv6first", "--use-system-ca", "--no-network-family-autoselection"]);
  });
}
