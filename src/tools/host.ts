import { consoleLogger } from "../config.js";
import type { Config } from "../config.js";
import type { Context } from "../context.js";
import { closedError } from "../context.js";
import { abortable } from "../events/client.js";
import type { Trust } from "../events/http-transport.js";
import { ConfigurationError, DualeAIConnectionError } from "../exceptions.js";
import { isPage, machineName, onStop, onWorkers, processId } from "../runtime.js";
import type { DualeAISDK } from "../types.js";
import { compileTool } from "./_contract.js";
import type { HostedTool } from "./_contract.js";
import type { ProcessHost, Registration } from "./process-host.js";
import { limit } from "./run.js";
import type { FindHost } from "./start.js";

/** The customer's functions, for one SDK. */
export interface ToolHost {
  readonly tool: DualeAISDK["tool"];
  readonly serveTools: DualeAISDK["serveTools"];
  /**
   * Before a Task is submitted: Duale AI must know its Tools when the model calls them. Does nothing without a Tool.
   * Throws after `close()`.
   */
  host(taskId: string, signal: AbortSignal | undefined): Promise<TaskTools>;
  /** Takes no new Task and no new call, lets the running ones finish, gives the others back. */
  close(): Promise<void>;
}
/** The Tools of one Task that is about to be submitted. One of the two is called, once. */
export interface TaskTools {
  /** Duale AI has the Task: its Tools stay until its end. */
  submitted(): void;
  /** The request failed. The Task can still be running: the same request, sent again, gives it its Tools back. */
  failed(): void;
}
export const NO_TOOLS: TaskTools = { submitted: () => undefined, failed: () => undefined };

/** What hosts the Tools of one SDK. A person has none of it. */
type HostSettings = Pick<Config, "trust" | "agentId"> &
  NonNullable<Config["hosting"]> & { readonly findHost: FindHost };

/** The functions that one SDK declares, by name. */
export class DeclaredTools {
  readonly all = new Map<string, HostedTool>();
  /** While `serveTools()` runs: Duale AI knows the Tools by then. */
  isServing = false;

  readonly tool: DualeAISDK["tool"] = (options, run) => {
    const tool = compileTool(options, run);
    const { name } = tool.published.tool;
    if (this.all.has(name)) throw new TypeError(`Tool "${name}" is declared twice: give each Tool its own name`);
    if (this.isServing) {
      throw new TypeError(`Tool "${name}" is declared after serveTools(): declare every Tool before it`);
    }
    this.all.set(name, tool);
    return run;
  };

  /** Runs `work` as the one `serveTools()` of its SDK. */
  async serve(work: () => Promise<void>): Promise<void> {
    if (this.all.size === 0) {
      throw new ConfigurationError("serveTools() has no Tool to serve: call sdk.tool() before it.", {});
    }
    if (this.isServing) throw new ConfigurationError("serveTools() runs already: one call serves every Tool.", {});
    this.isServing = true;
    try {
      await work();
    } finally {
      this.isServing = false;
    }
  }
}

export function toolHost(context: Context, settings: HostSettings): ToolHost {
  const { log, timing } = context;
  const tools = new DeclaredTools();
  let isClosing = false;
  /** The registration of `serveTools()`, while it runs. */
  let serving: Registration | undefined;
  const registrations = new Set<Registration>();
  /** Of the last registration: its connection can still be open. */
  let used: ProcessHost | undefined;
  /** The Tasks that have Tools of their own, by ID: one can be asked for twice. */
  const tasks = new Map<string, { readonly registration: Registration; askers: number; isSubmitted: boolean }>();

  function refuseClosed(): void {
    context.closed.throwIfAborted();
    // Nobody would answer the calls of a new Task.
    if (isClosing) throw new DualeAIConnectionError("The SDK is closing: it takes no new Task.", {});
  }

  function register(trust: Trust, taskId: string | undefined): Registration {
    const { maxConcurrentTools } = settings;
    const agentId = settings.agentId();
    const registration = settings.findHost(trust, settings.token(), timing).register({
      agentId,
      taskId,
      tools: new Map(tools.all),
      maxConcurrentTools,
      log,
      interrupt() {
        context.interrupt();
      },
    });
    used = registration.host;
    registrations.add(registration);
    whenOver(registration, () => registrations.delete(registration));
    return registration;
  }

  /** One registration for one Task ID, however many ask for it at once. */
  function taskOf(trust: Trust, taskId: string) {
    const known = tasks.get(taskId);
    if (known !== undefined) return known;
    const registration = register(trust, taskId);
    // Meanwhile: the request of the Task would start with the same round trips once Duale AI took the Tools. It then says
    // what fails here.
    const late = AbortSignal.timeout(timing.callMs);
    context.transport.prepare("http-bridge", AbortSignal.any([context.closed, late])).catch(() => undefined);
    const task = { registration, askers: 0, isSubmitted: false };
    tasks.set(taskId, task);
    whenOver(registration, () => {
      forget(taskId, registration);
    });
    return task;
  }
  /** The same Task ID then gets a registration that takes its calls: this one ends. */
  function forget(taskId: string, registration: Registration): void {
    if (tasks.get(taskId)?.registration === registration) tasks.delete(taskId);
  }

  async function host(taskId: string, signal: AbortSignal | undefined): Promise<TaskTools> {
    refuseClosed();
    if (tools.all.size === 0) return NO_TOOLS;
    const trust = await settings.trust();
    refuseClosed();
    const accepted = async (registration: Registration): Promise<void> => {
      await (signal === undefined ? registration.accepted : abortable(registration.accepted, signal));
      // Nobody would answer the calls of a Task that starts while its Tools end.
      if (registration.loss !== undefined) throw registration.loss;
      if (registration.isStopping) throw closedError();
    };
    if (serving !== undefined) {
      await accepted(serving);
      return NO_TOOLS;
    }
    const task = taskOf(trust, taskId);
    task.askers += 1;
    const failed = (): void => {
      task.askers -= 1;
      if (task.askers > 0 || task.isSubmitted) return;
      forget(taskId, task.registration);
      void task.registration.finish(0, false);
    };
    try {
      await accepted(task.registration);
    } catch (error) {
      failed();
      throw error;
    }
    return {
      submitted() {
        task.askers -= 1;
        task.isSubmitted = true;
      },
      failed,
    };
  }

  async function serve(): Promise<void> {
    let stop: Promise<void> | undefined;
    const isStopping = () => stop !== undefined;
    const forgetSignals = onStop(() => {
      stop = serving?.host.stop() ?? Promise.resolve();
    });
    const hideInfo = log === consoleLogger ? consoleLogger.showInfo() : undefined;
    try {
      const trust = await settings.trust();
      // `close()` or a signal came while the roots were read.
      if (isClosing || isStopping()) return;
      const registration = (serving = register(trust, undefined));
      const tellAccepted = (agentId: string): void => {
        log.info(servingLine(tools.all, agentId, registration.host.slots));
      };
      registration.accepted.then(tellAccepted, () => undefined);
      await registration.over;
      await stop;
    } finally {
      forgetSignals();
      hideInfo?.();
      serving = undefined;
    }
  }

  return {
    tool: tools.tool,
    async serveTools() {
      if (isPage() || onWorkers()) {
        throw new ConfigurationError("serveTools() needs a process that stays up, on Node or Bun.", {});
      }
      refuseClosed();
      await tools.serve(serve);
    },
    host,
    async close() {
      isClosing = true;
      await Promise.all(Array.from(registrations, (one) => one.finish(timing.closeMs, true)));
      await used?.leave();
    },
  };
}

function whenOver({ over }: Registration, run: () => void): void {
  over.then(run, run);
}

function servingLine(tools: ReadonlyMap<string, HostedTool>, agentId: string, slots: number): string {
  const count = tools.size === 1 ? "1 Tool" : `${tools.size} Tools`;
  const names = Array.from(tools, ([name, { timeoutMs }]) => `${name} (${limit(timeoutMs)})`).join(", ");
  const calls = slots === 1 ? "1 call" : `${slots} calls`;
  return `Serving ${count} of Agent ${agentId} from ${machineName()} (${processId()}): ${names}. Up to ${calls} at once.`;
}

/** For a person: a page would host the functions of the customer's server. */
export function noToolHost(): ToolHost {
  const refuse = (call: string): ConfigurationError =>
    new ConfigurationError(`${call} needs a service token: an SDK that signs a person in hosts no Tool.`, {});
  return {
    tool() {
      throw refuse("tool()");
    },
    serveTools: () => Promise.reject(refuse("serveTools()")),
    host: () => Promise.resolve(NO_TOOLS),
    close: () => Promise.resolve(),
  };
}
