import { DualeAIConnectionError } from "./exceptions.js";
import type { DualeAIError } from "./exceptions.js";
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
  /** For the Tool Calls that still run when `close()` is called. Kubernetes ends a process after 30 seconds. */
  readonly closeMs: number;
  /** A function that keeps the process from everything else for this long is worth a line. */
  readonly heldMs: number;
  readonly host: HostTiming;
}

/**
 * The waits of a host. Duale AI gives the Tool Calls of a host to another one when it hears nothing of it for 10 seconds.
 * Each field is a plain value: they travel to the thread that holds the connection.
 */
export interface HostTiming {
  /**
   * Between two heartbeats: while a run has no receipt or a registration no answer yet, and at any other time. Duale AI
   * expects both times.
   */
  readonly busyMs: number;
  readonly idleMs: number;
  /**
   * The connection is dead when nothing comes for this long after a heartbeat. The second limit is for while results
   * still leave, or more than 60 KiB of heartbeat, results and Tools have no answer: a slow line takes longer for them.
   */
  readonly deadMs: number;
  readonly deadLargeMs: number;
  /**
   * A functions' side that does not answer for this long is offered nothing more, except the calls of a Task that has Tools
   * of its own. A function that ends this soon after its time limit was cancelled in time. The goodbye of the last
   * connection has as long to be answered.
   */
  readonly muteMs: number;
  /** For each step of an opening: its key and its credential, its WebSocket, and the request that says why it failed. */
  readonly openMs: number;
  /** For its WebSocket, once the outage lasts. */
  readonly openLateMs: number;
  /** An outage lasts from this many failures in a row: before, most pass by themselves. */
  readonly lasting: number;
  /**
   * From the start of a try that failed, or from the end of a connection that Duale AI closed with a problem or that was
   * cut before any answer, to the next one: by the number of failures in a row, the last for all others.
   */
  readonly triesMs: readonly number[];
  /** The random part of this wait, once the outage lasts. It spreads the hosts that failed together. */
  readonly spreadMs: number;
  /**
   * For Duale AI to take a registration. After it, `ask()` or `serveTools()` throws: a wrong release then fails at its
   * start, and the hosts that work stay.
   */
  readonly acceptMs: number;
  /**
   * Before a new connection in place of one that was cut, from the first to the second: when a run, a result or a
   * registration waits for it, and when nothing does. At random, so that the hosts that were cut together do not come back
   * together.
   */
  readonly backBusyMs: readonly [number, number];
  readonly backIdleMs: readonly [number, number];
  /**
   * For the running functions, after a signal that ends the process or a right that is lost. Docker ends a process 10
   * seconds after its signal.
   */
  readonly stopMs: number;
  /** For the receipts of the last results. */
  readonly receiptsMs: number;
  /**
   * How long the WebSocket stays once no function is registered: the next `ask()` then waits for one round trip to have
   * its functions accepted, and not for those that open another one. The same in every SDK of Duale AI. Zero where the
   * next call could not use it. HTTP connections keep the time of the runtime: a heartbeat shows soon that a WebSocket
   * died, while a request on a dead HTTP connection waits for `callMs`.
   */
  readonly lingerMs: number;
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
  closeMs: 20_000,
  heldMs: 1_000,
  host: {
    busyMs: 3_000,
    idleMs: 20_000,
    deadMs: 2_000,
    deadLargeMs: 5_000,
    muteMs: 1_000,
    openMs: 3_000,
    openLateMs: 5_000,
    lasting: 3,
    triesMs: [1_000, 1_000, 2_000, 4_000, 7_000],
    spreadMs: 1_000,
    acceptMs: 30_000,
    backBusyMs: [0, 2_000],
    backIdleMs: [5_000, 15_000],
    stopMs: 8_000,
    receiptsMs: 3_000,
    lingerMs: 120_000,
  },
};

/** What every part of one SDK shares. */
export class Context {
  readonly transport: Transport;
  readonly timing: Timing;
  readonly log: Logger;
  #calls = new AbortController();

  constructor({ transport, timing, log }: Pick<Context, "transport" | "timing" | "log">) {
    this.transport = transport;
    this.timing = timing;
    this.log = log;
  }

  /**
   * Aborts when the SDK closes, with the error that a waiting call throws. On a host, SIGTERM and Ctrl+C abort it too, and
   * a new one takes its place: read it at the start of each call.
   */
  get closed(): AbortSignal {
    return this.#calls.signal;
  }
  /** Ends every call, and refuses new ones. */
  close(error: DualeAIError): void {
    this.#calls.abort(error);
  }
  /** Ends the calls that wait now. A later one works, unless the SDK is closed. */
  interrupt(): void {
    if (this.closed.aborted) return;
    this.#calls.abort(closedError());
    this.#calls = new AbortController();
  }
}
/** The error of a call that waits when the SDK closes, or when a signal ends the process. */
export function closedError(): DualeAIError {
  return new DualeAIConnectionError("The SDK was closed before this call ended. close() stops no Task.", {});
}
