// An SDK that hosts Tools, in this process, beside a platform that calls them.
import { type HostTiming, type Timing, TIMING } from "../../dist/context.js";
import type { BridgeTaskCreateRequest } from "../../dist/models/bridge.types.js";
import { connectedSdk } from "../../dist/sdk.js";
import { hostBeside, hostTable } from "../../dist/tools/start.js";
import type { DualeAISDK, Logger, SDKOptions } from "../../dist/types.js";
import { completed, LiveTask } from "./live-task.ts";
import { type Platform, startPlatform, TASKS } from "./platform.ts";
import { ROOTS_LINE } from "./shared.ts";
import type { CallRequest, ToolCall } from "./tool-calls.ts";

export const TASK = "task-000000000001";

/** The waits of a host, without the seconds that only spare a network. */
const QUICK: HostTiming = {
  ...TIMING.host,
  busyMs: 50,
  idleMs: 100,
  triesMs: [1, 1, 2, 4, 7],
  spreadMs: 1,
  backBusyMs: [0, 1],
  backIdleMs: [1, 2],
  stopMs: 1_000,
  receiptsMs: 1_000,
  lingerMs: 0,
};

interface LogLine {
  readonly level: string;
  readonly message: string;
  readonly details: { readonly error?: unknown };
}
export interface Hosted {
  readonly sdk: DualeAISDK;
  readonly platform: Platform;
  readonly logger: Logger;
  /** Without those of the level "debug". */
  readonly logged: LogLine[];
  readonly debugged: LogLine[];
  /** Another SDK of the same process. */
  another(options?: SDKOptions): DualeAISDK;
  /** Hands the Task over, and hosts the Tools for it. */
  readonly ask: (taskId?: string) => Promise<unknown>;
  /** The model calls a Tool, which its host is offered. */
  call(request?: CallRequest & { readonly taskId?: string }): ToolCall;
  /** The Task ends, and Duale AI closes its Tools. */
  end(taskId?: string): void;
  stop(): Promise<void>;
}

let last: Hosted | undefined;
/** Stops the last one first: a platform takes the place of the network, so there is one at a time. */
export async function startHosted(
  timing: Partial<Omit<Timing, "host">> & { host?: Partial<HostTiming> } = {},
): Promise<Hosted> {
  await stopHosted();
  const platform = await startPlatform();
  const { token, endpoint, trustedRootsFile, toolCalls } = platform;
  const tasks = new Map<string, LiveTask>();
  platform.on("http-bridge", "POST", TASKS, ({ body }) => {
    const { task_id } = body as BridgeTaskCreateRequest;
    if (!tasks.has(task_id)) tasks.set(task_id, new LiveTask());
    return { status: 202 };
  });
  platform.on("http-bridge", "GET", new RegExp(`^${TASKS}/`), ({ path }) => {
    const task = tasks.get(path.slice(TASKS.length + 1));
    return task?.answer ?? { status: 404 };
  });

  const logged: LogLine[] = [];
  const debugged: LogLine[] = [];
  const write =
    (level: string) =>
    (message: string, details: LogLine["details"] = {}) => {
      if (message !== ROOTS_LINE) (level === "debug" ? debugged : logged).push({ level, message, details });
    };
  const logger = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
  const waits = { ...TIMING, firstWaitMs: 1, lastWaitMs: 2, crowdedWaitMs: 1, closeMs: 1_000, ...timing };
  const findHost = hostTable(hostBeside);
  const connect = (options: SDKOptions): DualeAISDK =>
    connectedSdk(
      { token, endpoint, trustedRootsFile, logger, ...options },
      { ...waits, host: { ...QUICK, ...timing.host } },
      findHost,
    );
  const all = [connect({})];
  const [sdk] = all as [DualeAISDK];
  last = {
    sdk,
    platform,
    logger,
    logged,
    debugged,
    another(options = {}) {
      const other = connect(options);
      all.push(other);
      return other;
    },
    ask: (taskId = TASK) => sdk.ask("Work.", { taskId }),
    call: ({ taskId = TASK, ...request } = {}) => toolCalls.call(taskId, request),
    end(taskId = TASK) {
      tasks.get(taskId)?.send(completed("ok", null));
      toolCalls.end(taskId);
    },
    async stop() {
      await Promise.all(all.map((one) => one.close()));
      await platform.stop();
    },
  };
  return last;
}
export async function stopHosted(): Promise<void> {
  const hosted = last;
  last = undefined;
  await hosted?.stop();
}
