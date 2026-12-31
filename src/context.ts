import type { Transport } from "./events/transport.js";
import type { Logger } from "./types.js";

/** The waits of the SDK. `dualeai/testing` has shorter ones. */
export interface Timing {
  /** Tries of one call, and connections in a row that bring nothing, before an error. */
  readonly attempts: number;
  /**
   * For each try of a call that is not a stream. Longer than the time after which Duale AI gives up a read: its answer
   * then says so, and the read is not sent again.
   */
  readonly callMs: number;
  /** Without a sign of life, a stream is opened again. */
  readonly silenceMs: number;
  /** The wait doubles from the first to the last, with a random part. */
  readonly firstWaitMs: number;
  readonly lastWaitMs: number;
  /** At least this long after "too many requests" that gives no wait. */
  readonly crowdedWaitMs: number;
  /** The longest wait between two reads of a document that is not ready. The first waits are shorter. */
  readonly documentPollMs: number;
  /** Between two messages to a page. Each holds the whole text: one for each piece of it would weigh far more. */
  readonly stepMs: number;
  /**
   * Duale AI forgets the Tools 240 seconds after the last offer. They are offered again once this has passed, which
   * leaves time for another try.
   */
  readonly offerMs: number;
  // TODO: by default, this is all the time that Kubernetes gives a process to end, so a call that uses it all is cut
  // before its answer leaves. Take the 20 seconds of the Python SDK, here and in each public text that says 30.
  /** For the Tool calls that still run when `close()` is called. */
  readonly closeMs: number;
}
export const TIMING: Timing = {
  attempts: 5,
  callMs: 75_000,
  silenceMs: 60_000,
  firstWaitMs: 1_000,
  lastWaitMs: 10_000,
  crowdedWaitMs: 10_000,
  documentPollMs: 5_000,
  stepMs: 100,
  offerMs: 100_000,
  closeMs: 30_000,
};

/** What every part of one SDK shares. */
export interface Context {
  readonly transport: Transport;
  readonly timing: Timing;
  readonly log: Logger;
  /** Aborts when the SDK closes, with the error that a waiting call throws. */
  readonly closed: AbortSignal;
}
