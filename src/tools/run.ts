// One call of a function, and what the log says of it. The same for a real call and for one of `dualeai/testing`.
import type { Context } from "../context.js";
import { DualeAIError } from "../exceptions.js";
import type { ToolRunEndReason, ToolRunSuccess } from "../models/bridge.types.js";
import type { Logger, ToolContext } from "../types.js";
import { RefusedInput } from "./_contract.js";
import type { HostedTool } from "./_contract.js";
import { asksAnotherHost, errorInLine, inLine } from "./errors.js";
import { toolSuccessOutput } from "./serialization.js";

/** How a function ended. */
export type Outcome =
  | { readonly type: "value"; readonly output: ToolRunSuccess["output"] }
  | { readonly type: "failure"; readonly error: unknown }
  /** It threw a `TryAnotherHost`. */
  | { readonly type: "release"; readonly error: unknown };

/** Checks what the model sent, calls the function, and checks what it returned. Never rejects. */
export async function runTool(
  tool: HostedTool,
  input: Readonly<Record<string, unknown>>,
  context: ToolContext,
  { log, timing }: Pick<Context, "log" | "timing">,
): Promise<Outcome> {
  try {
    const checked = await tool.check(input);
    // A check can take time: the function never starts after its time limit. What holds the thread holds its timer too.
    context.signal.throwIfAborted();
    if (context.remainingMs() === 0) throw new DOMException("The time limit passed before the start.", "TimeoutError");
    const start = performance.now();
    let returned: unknown;
    try {
      returned = tool.run(checked, context);
    } finally {
      // Until its first `await`, a function keeps the process from everything else.
      const ms = performance.now() - start;
      if (ms >= timing.heldMs) log.warn(`"${tool.published.tool.name}" held the whole process for ${measured(ms)}.`);
    }
    return { type: "value", output: toolSuccessOutput(await returned) };
  } catch (error) {
    return { type: asksAnotherHost(error) ? "release" : "failure", error };
  }
}

// The log

/** Who asked for a call, and which one: enough to find it again, and never what it holds. */
export interface CallNames {
  readonly tool: string;
  readonly startedBy: string;
  readonly taskId: string;
  readonly toolCallId: string;
}
const nameOf = ({ tool }: CallNames): string => `"${tool}"`;
const whose = ({ startedBy, taskId, toolCallId }: CallNames): string =>
  `(${startedBy}, Task ${taskId}, call ${toolCallId})`;

/** A time that was measured. */
function measured(ms: number): string {
  return `${ms < 9_950 ? (ms / 1_000).toFixed(1) : Math.round(ms / 1_000)} s`;
}
/** A time limit. */
export function limit(ms: number): string {
  return `${Number((ms / 1_000).toFixed(1))} s`;
}

export function answeredLine(call: CallNames, tookMs: number): string {
  return `${nameOf(call)} answered in ${measured(tookMs)}. ${whose(call)}`;
}

/** Says why the model gets no value. The error is there whole, except for a wrong input: the model reads that one. */
export function logFailure(log: Logger, call: CallNames, tookMs: number, error: unknown): void {
  if (error instanceof RefusedInput) {
    const inputs = error.inputs === "" ? "" : ` ${error.inputs}`;
    log.warn(`${nameOf(call)} did not run: wrong input${inputs}. ${whose(call)}`);
    return;
  }
  log.error(`${nameOf(call)} failed after ${measured(tookMs)}: ${errorInLine(error)}. ${whose(call)}`, { error });
}

/** The function threw a `TryAnotherHost`. The error behind it is there whole. */
export function logRelease(log: Logger, call: CallNames, error: unknown): void {
  const { message, cause } = error as Error;
  log.warn(releasedLine(call, inLine(message)), ...(cause === undefined ? [] : [{ error: cause }]));
}
/** This host stops before the function ended: another one runs the call again. */
export function stoppingLine(call: CallNames): string {
  return releasedLine(call, "this host stops");
}
function releasedLine(call: CallNames, why: string): string {
  return `${nameOf(call)} released the call${why === "" ? "" : `: ${why}`}. ${whose(call)}`;
}
export function againLine(call: CallNames, run: number): string {
  return `${nameOf(call)} starts again, run ${run}. ${whose(call)}`;
}
export function lateLine(call: CallNames, limitMs: number, slots: number): string {
  return `${nameOf(call)} gave no answer in ${limit(limitMs)}, and still runs: it keeps 1 of ${slots} slots. ${whose(call)}`;
}
export function cancelledLine(call: CallNames, limitMs: number): string {
  return `${nameOf(call)} gave no answer in ${limit(limitMs)}, and was cancelled. ${whose(call)}`;
}
/** `running`: the calls that took every slot. Null when one was free, and the start came too late. */
export function neverStartedLine(call: CallNames, limitMs: number, running: number | null): string {
  if (running === null)
    return `${nameOf(call)} was not started: its time limit of ${limit(limitMs)} had passed. ${whose(call)}`;
  const others = running === 1 ? "1 call runs" : `${running} calls run`;
  return `${nameOf(call)} waited ${limit(limitMs)} for a free slot, and was not started: ${others}. ${whose(call)}`;
}

/** A word that this version does not know has a text too. */
const FOR_NOTHING: Readonly<Record<ToolRunEndReason, string>> = {
  answered: "another run gave its answer first",
  moved: "another host has the call",
  time_limit: "its time limit had passed",
  task_ended: "its Task had ended",
  access_lost: "whoever started the Task no longer has access",
  tool_gone: "no running host had the Tool any more",
  hosts_lost: "several hosts stopped while they ran the call",
  unknown: "Duale AI does not know this run",
};
/** `reason` is null when the whole registration was refused, and an error when something else ended it. */
export function forNothingLine(
  call: CallNames,
  tookMs: number,
  reason: ToolRunEndReason | DualeAIError | null,
): string {
  const texts: Readonly<Record<string, string | undefined>> = FOR_NOTHING;
  let why = "this host may no longer serve it";
  if (reason instanceof DualeAIError) why = inLine(reason.message);
  else if (reason !== null) why = texts[reason] ?? "Duale AI no longer waits for it";
  return `${nameOf(call)} ended after ${(tookMs / 1_000).toFixed(1)} s, for nothing: ${why}. ${whose(call)}`;
}
/** Nobody can say whether a value counted: its receipt never came, or no longer knows the run. */
export function unheardLine(call: CallNames, tookMs: number): string {
  return `${nameOf(call)} ended after ${(tookMs / 1_000).toFixed(1)} s, and Duale AI did not say whether its answer counted. ${whose(call)}`;
}
