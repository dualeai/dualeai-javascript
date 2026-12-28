// What several test files need.
import assert from "node:assert/strict";
import { TIMING, type Timing } from "../../dist/context.js";
import { connectedSdk } from "../../dist/sdk.js";
import type { DualeAISDK, Logger } from "../../dist/types.js";
import type { Platform } from "./platform.ts";

export const quiet: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** An SDK on `platform` that waits a millisecond before it tries again. */
export function quickSdk(
  { token, endpoint }: Pick<Platform, "token" | "endpoint">,
  changes: Partial<Timing>,
  logger = quiet,
): DualeAISDK {
  return connectedSdk({ token, endpoint, logger }, { ...TIMING, firstWaitMs: 1, ...changes });
}

/** What never comes fails the test: no run waits for ever. */
export async function until(condition: () => boolean): Promise<void> {
  const limit = performance.now() + 10_000;
  while (!condition()) {
    assert.ok(performance.now() < limit, `This never came: ${String(condition)}`);
    // Not a timer: a test can count the timers that are left.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** The timers that still run after `work`, among those that it started. `work` can read how many run so far. */
export async function timersLeft(work: (running: () => number) => Promise<void>): Promise<number> {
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
    await work(() => running.size);
    return running.size;
  } finally {
    Object.assign(globalThis, real);
  }
}

/** Why Duale AI refuses a request, in the form that it gives. */
export function problem(status: number, code: string, detail: string) {
  return { type: "about:blank", title: "Refused", status, detail, error_code: code };
}
