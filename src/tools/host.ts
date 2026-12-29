import type { Context } from "../context.js";
import { abortable, call, followTask, settlesWithin } from "../events/client.js";
import { tasksPath } from "../events/transport.js";
import { BusinessError, DualeAIConnectionError } from "../exceptions.js";
import type {
  AgentRegistrationMessage,
  BridgeToolResultsRequest,
  BridgeToolUseResponse,
} from "../models/bridge.types.js";
import { onWorkers } from "../runtime.js";
import type { DualeAISDK } from "../types.js";
import { VERSION } from "../version.js";
import { toHex } from "../wire.js";
import { compileTool, type HostedTool } from "./_contract.js";
import { formatToolError } from "./errors.js";
import { toolSuccessOutput } from "./serialization.js";

/** For an answer that starts to travel at the time limit, and for those that `close()` gives in place of a function. */
const LAST_ANSWERS_MS = 5_000;

type ToolResult = BridgeToolResultsRequest["tool_results"][number];

/** The customer's functions, for the Tasks that one SDK delegates. */
export interface ToolHost {
  readonly tool: DualeAISDK["tool"];
  /**
   * Offers the declared Tools to the Tasks of the Agent. Does nothing without a Tool, or when the last offer holds.
   * Throws after `close()`.
   */
  offer(signal: AbortSignal | undefined): Promise<void>;
  /** Runs the calls of one Task until its end, if a Tool is declared by now. Never throws. */
  serve(taskId: string): void;
  /** Takes no new Task and no new call, lets the running ones finish, answers the others. */
  close(): Promise<void>;
}

export function toolHost(context: Context): ToolHost {
  const { log, timing, transport } = context;
  const tools = new Map<string, HostedTool>();
  let processId: string | undefined;
  let last = { tools: 0, at: 0 };
  let offering: Promise<void> | undefined;
  /** The time limit of each call received: a call comes again when its Task is read twice, and is refused after that. */
  const remembered = new Map<string, number>();
  const running = new Set<Promise<void>>();
  /** Ends the reading, then the functions. */
  const [closing, stopping] = [new AbortController(), new AbortController()];

  async function offer(signal: AbortSignal | undefined): Promise<void> {
    context.closed.throwIfAborted();
    // Nobody would answer the calls of a new Task.
    if (closing.signal.aborted) throw new DualeAIConnectionError("The SDK is closing: it takes no new Task.", {});
    // A Tool is only ever added, so their number tells that one is new. An age below zero: the clock was set back.
    while (tools.size > 0 && (last.tools !== tools.size || Math.abs(Date.now() - last.at) >= timing.offerMs)) {
      if (onWorkers()) {
        // There, a request cannot wait for the connection of another request.
        await sendOffer(signal);
      } else {
        // Many calls of ask() at once share one offer, which goes on when one of them is given up.
        offering ??= sendOffer(undefined).finally(() => {
          offering = undefined;
        });
        await (signal === undefined ? offering : abortable(offering, signal));
      }
    }
  }

  async function sendOffer(signal: AbortSignal | undefined): Promise<void> {
    const offered = Array.from(tools.values(), ({ published }) => published);
    offered.sort((a, b) => (a.tool.name < b.tool.name ? -1 : 1));
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(offered)));
    // Not before: Workers gives no random value while a module loads.
    processId ??= crypto.randomUUID();
    const message: Omit<AgentRegistrationMessage, "agent_id"> = {
      process_id: processId,
      tools: offered,
      config_hash: toHex(hash),
      // The same for each try of this one offer, which Duale AI then takes once.
      manifest_publication_id: crypto.randomUUID(),
      time: new Date().toISOString(),
      sdk_version: VERSION,
    };
    await call(
      context,
      "http-bridge",
      ({ agentId }) => ({
        method: "POST",
        path: "/v1/hpke/agent/registration",
        body: { ...message, agent_id: agentId },
      }),
      { read: null, taskId: null, signal },
    );
    last = { tools: offered.length, at: Date.now() };
  }

  function serve(taskId: string): void {
    if (tools.size === 0) return;
    // Twice in the time that an offer holds, so that none is much older.
    const again = setInterval(() => {
      // Whoever began that one says what goes wrong.
      if (offering !== undefined) return;
      offer(closing.signal).catch((error: unknown) => {
        if (closing.signal.aborted) return;
        log.warn("The Tools could not be offered again: Duale AI forgets them after some minutes", { taskId, error });
      });
    }, timing.offerMs / 2);
    // An outage does not end this reading: nothing would start it again.
    followTask(context, { taskId, signal: closing.signal, patient: true }, (event) => {
      if (event.type === "tool.use") receive(taskId, event);
    })
      .catch((error: unknown) => {
        if (!closing.signal.aborted) log.error("The Tool calls of a Task can no longer be read", { taskId, error });
      })
      .finally(() => {
        clearInterval(again);
      });
  }

  function receive(taskId: string, use: BridgeToolUseResponse): void {
    // Without a time limit, the call is for a Tool that Duale AI runs itself.
    if (closing.signal.aborted || use.deadline_at === null) return;
    const details = { tool: use.name, taskId, toolCallId: use.tool_call_id };
    const tool = tools.get(use.name);
    if (tool === undefined) {
      log.warn(
        "A Task called a Tool that this SDK Tool Host does not declare: another one uses the same Agent",
        details,
      );
      return;
    }
    const now = transport.now();
    for (const [key, until] of remembered) if (until <= now) remembered.delete(key);
    // The model can give one ID to two calls of a Task. The time limit tells them apart, and is the same for a repeat.
    const key = JSON.stringify([taskId, use.tool_call_id, use.name, use.deadline_at]);
    if (remembered.has(key)) return;
    const deadline = Date.parse(use.deadline_at);
    if (deadline <= now) {
      log.debug("A Tool call came after its time limit, such as one of before a restart", details);
      return;
    }
    remembered.set(key, deadline);
    const work = answer(tool, taskId, use, Math.min(tool.timeoutMs, deadline - now))
      .catch((error: unknown) => {
        if (!context.closed.aborted) log.error("The answer to a Tool call could not be sent", { ...details, error });
      })
      .finally(() => running.delete(work));
    running.add(work);
  }

  async function answer(tool: HostedTool, taskId: string, use: BridgeToolUseResponse, leftMs: number): Promise<void> {
    const toolCallId = use.tool_call_id;
    // The function ran, and does not run again: its answer is tried for as long as Duale AI takes it.
    // Node takes whole milliseconds here.
    const until = AbortSignal.timeout(Math.ceil(leftMs) + LAST_ANSWERS_MS);
    const late = new AbortController();
    const timer = setTimeout(() => {
      late.abort(new DOMException("The function gave no answer in time.", "TimeoutError"));
    }, leftMs);
    const signal = AbortSignal.any([late.signal, stopping.signal]);
    const tell = (message: string, error: unknown): void => {
      const details = { tool: use.name, taskId, toolCallId };
      try {
        log.error(message, { ...details, error });
      } catch (refusal) {
        // Such as a logger that writes JSON, for an error that holds itself. The model still needs an answer.
        log.error(`${message}, and the logger refused its error`, { ...details, error: refusal });
      }
    };
    const run = tool.run(use.input, { signal, taskId, toolCallId });
    let result: ToolResult;
    try {
      const value = await abortable(run, signal);
      result = { type: "success", tool_call_id: toolCallId, output: toolSuccessOutput(value) };
    } catch (error) {
      tell("A Tool call failed", error);
      result = { type: "error", tool_call_id: toolCallId, message: formatToolError(error) };
      // A function that was given up can still fail, such as when `signal` ended its query: its own error says why.
      run.catch((later: unknown) => {
        if (later !== error) tell("A function failed after its Tool call had ended", later);
      });
    } finally {
      clearTimeout(timer);
    }

    const send = (one: ToolResult): Promise<void> => {
      const body: BridgeToolResultsRequest = { type: "tool_results", task_id: taskId, tool_results: [one] };
      return call(context, "http-bridge", (target) => ({ method: "POST", path: tasksPath(target), body }), {
        read: null,
        taskId,
        signal: until,
        patient: true,
      });
    };
    try {
      await send(result);
    } catch (error) {
      if (!(error instanceof BusinessError) || result.type === "error") throw error;
      // Such as a result that is too long. Without this answer, the model would wait until the time limit.
      const message = formatToolError(`The function ended, but its result was refused: ${error.message}`);
      await send({ type: "error", tool_call_id: toolCallId, message });
    }
  }

  async function close(): Promise<void> {
    closing.abort();
    if (await settlesWithin(Promise.allSettled(running), timing.closeMs)) return;
    stopping.abort(new DOMException("The SDK Tool Host stopped before this function ended.", "AbortError"));
    await settlesWithin(Promise.allSettled(running), LAST_ANSWERS_MS);
  }

  return {
    tool(options, run) {
      const tool = compileTool(options, run);
      const { name } = tool.published.tool;
      if (tools.has(name)) throw new TypeError(`Tool "${name}" is declared twice: give each Tool its own name`);
      tools.set(name, tool);
      return run;
    },
    offer,
    serve,
    close,
  };
}
