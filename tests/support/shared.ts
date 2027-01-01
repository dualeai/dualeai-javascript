// What several test files need.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TIMING, type Timing } from "../../dist/context.js";
import { connectedSdk } from "../../dist/sdk.js";
import { hostBeside } from "../../dist/tools/start.js";
import type { DualeAISDK, Logger, SDKOptions } from "../../dist/types.js";
import type { Platform } from "./platform.ts";

export const quiet: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  version: string;
};
/** How the SDK names itself in each request and each WebSocket. */
export const USER_AGENT = `dualeai-js/${version}`;

/** What the SDK logs of its roots at the first call. A logger that tests another line leaves it out. */
export const ROOTS_LINE = "The SDK uses only the keys that these roots signed";

/** An SDK on `platform` that waits a millisecond before it tries again, and hosts its Tools in this thread. */
export function quickSdk(
  {
    token,
    endpoint,
    trustedRootsFile,
    agentId,
  }: Pick<Platform, "token" | "endpoint" | "trustedRootsFile"> & Pick<SDKOptions, "agentId">,
  changes: Partial<Timing>,
  logger = quiet,
): DualeAISDK {
  const options = { token, endpoint, trustedRootsFile, logger, ...(agentId !== undefined && { agentId }) };
  return connectedSdk(options, { ...TIMING, firstWaitMs: 1, ...changes }, hostBeside);
}

/**
 * For a test that starts processes, or takes more than a second: a busy machine makes it much longer. When it hangs, what
 * it started ends before the next test. After 5 s without this, Bun starts the next one beside it, which then fails too.
 */
export const LONG = { timeout: 60_000 };

/** What never comes fails the test: no run waits for ever. */
export async function until(condition: () => boolean): Promise<void> {
  const limit = performance.now() + 10_000;
  while (!condition()) {
    assert.ok(performance.now() < limit, `This never came: ${String(condition)}`);
    // Not a timer: a test can count the timers that are left.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Runs `work` with other global names, until it ends. */
export async function withGlobals(values: Record<string, unknown>, work: () => unknown): Promise<void> {
  const before = Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  try {
    for (const [name, value] of Object.entries(values)) {
      Object.defineProperty(globalThis, name, { value, configurable: true });
    }
    await work();
  } finally {
    for (const [name, descriptor] of before) {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
      else Object.defineProperty(globalThis, name, descriptor);
    }
  }
}

/** The timers that still run after `work`, among those that it started. */
export async function timersLeft(work: () => Promise<void>): Promise<number> {
  const real = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  };
  const running = new Set<unknown>();
  Object.assign(globalThis, {
    setTimeout: (run: () => void, ms?: number) => {
      const timer = real.setTimeout(() => {
        running.delete(timer);
        run();
      }, ms);
      running.add(timer);
      return timer;
    },
    setInterval: (run: () => void, ms?: number) => {
      const timer = real.setInterval(run, ms);
      running.add(timer);
      return timer;
    },
    clearTimeout: (timer: ReturnType<typeof setTimeout> | undefined) => {
      running.delete(timer);
      real.clearTimeout(timer);
    },
    clearInterval: (timer: ReturnType<typeof setInterval> | undefined) => {
      running.delete(timer);
      real.clearInterval(timer);
    },
  });
  try {
    await work();
    return running.size;
  } finally {
    Object.assign(globalThis, real);
  }
}

/** Why Duale AI refuses a request, in the form that it gives. */
export function problem(status: number, code: string, detail: string) {
  return { type: "about:blank", title: "Refused", status, detail, error_code: code };
}
