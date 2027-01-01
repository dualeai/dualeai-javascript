// The functions' side of a host: it runs the Tool Calls that the exchange brings, where the developer runs the rest. All
// the SDK objects of a process that use one token share it, so that Duale AI sees one host.
import { closedError } from "../context.js";
import type { Timing } from "../context.js";
import { settlesWithin } from "../events/client.js";
import { DualeAIError } from "../exceptions.js";
import type { ToolHostResult, ToolRunEndReason } from "../models/bridge.types.js";
import { letEndBefore, nextTurn, nodeAsyncHooks } from "../runtime.js";
import type { Logger, ToolContext } from "../types.js";
import type { HostedTool } from "./_contract.js";
import { formatToolError } from "./errors.js";
import { runKey, unpackError } from "./port.js";
import type { Port, ToExchange, ToFunctions } from "./port.js";
import {
  againLine,
  answeredLine,
  cancelledLine,
  forNothingLine,
  lateLine,
  limit,
  logFailure,
  logRelease,
  neverStartedLine,
  runTool,
  stoppingLine,
  unheardLine,
} from "./run.js";
import type { CallNames, Outcome } from "./run.js";
import { resultMessage } from "./serialization.js";

/** The way to one exchange. */
export interface ExchangePort extends Port<ToExchange, ToFunctions> {
  /** Whether it keeps the process alive. */
  hold(isHeld: boolean): void;
  /** Nobody needs this exchange any more. */
  close(): void;
}
/** Starts an exchange. `failed` is called when it ends by itself. */
export type StartExchange = (failed: (error: DualeAIError) => void) => ExchangePort;

/** The Tools of one `serveTools()` or one `ask()`, from the first message to the last. */
export interface Registration {
  readonly host: ProcessHost;
  readonly agentId: string | undefined;
  /** Undefined for every Task of the Agent. */
  readonly taskId: string | undefined;
  readonly tools: ReadonlyMap<string, HostedTool>;
  readonly maxConcurrentTools: number;
  readonly log: Logger;
  /** Ends the other calls of its SDK that wait, when a signal ends the process. */
  readonly interrupt: () => void;
  /** Gives the ID of the Agent once Duale AI took them. Rejects when it never does. */
  readonly accepted: Promise<string>;
  /** Settles when they are over. Rejects with `loss`. */
  readonly over: Promise<undefined>;
  /**
   * Lets their functions end during `ms`, gives the rest back, then ends them. `isStop`: this host stops, and not only
   * one Task.
   */
  readonly finish: (ms: number, isStop: boolean) => Promise<void>;
  /** This host stops: nobody would answer the calls of a Task that starts now. */
  readonly isStopping: boolean;
  /** Why Duale AI or this SDK refused them, or why their exchange ended. What their functions still give no longer counts. */
  readonly loss: DualeAIError | undefined;
}
interface HeldRegistration extends Registration {
  readonly number: number;
  isAccepted: boolean;
  readonly acceptance: PromiseWithResolvers<string>;
  readonly end: PromiseWithResolvers<undefined>;
  /** They take no new call. */
  isClosing: boolean;
  isStopping: boolean;
  loss: DualeAIError | undefined;
  /** `loss` is a refusal, not the end of the exchange. */
  isRefused: boolean;
  /** Runs `work` in the asynchronous context of whoever asked for it. */
  readonly inContext: <T>(work: () => T) => T;
}

interface Run {
  readonly offer: Extract<ToFunctions, { type: "offer" }>["offer"];
  readonly registration: HeldRegistration;
  readonly tool: HostedTool;
  readonly names: CallNames;
  /** Its time limit, or the end of this host when it comes first. */
  endsAt: number;
  readonly aborter: AbortController;
  state: "offered" | "waiting" | "running" | "ended";
  /** Why Duale AI no longer counts it. */
  stopped: ToolRunEndReason | undefined;
  /** Its function still runs, and nothing of it counts: it reached its time limit, or this host gave the call back. */
  isGivenUp: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  tookMs: number;
  /** What was sent is a value. The log tells it only at its receipt, and everything else at once. */
  hasValue: boolean;
}

export class ProcessHost {
  readonly #timing: Timing;
  readonly #start: StartExchange;
  #port: ExchangePort | undefined;
  #numbers = 0;
  readonly #registrations = new Map<number, HeldRegistration>();
  /** Undefined after a registration came or left. Kept, because each Tool Call reads it several times. */
  #slots: number | undefined;
  /** Each run from its confirmation to the end of its function: each one takes a slot. */
  readonly #held = new Map<string, Run>();
  /** The functions that run now. */
  #running = 0;
  /** Those whose result has no receipt yet. */
  readonly #unread = new Map<string, Run>();
  /** Those that wait for a slot of this process, in order. */
  readonly #queue: Run[] = [];
  #stopping: Promise<void> | undefined;
  #willTurn = false;
  #willTellSlots = false;
  /** No connection is open without a registration. */
  #hasLeft = true;
  /** Called after each message, and when a function ends or reaches its time limit. */
  readonly #watchers = new Set<() => void>();

  constructor(start: StartExchange, timing: Timing) {
    this.#start = start;
    this.#timing = timing;
  }

  /** The Tool Calls that run at once here. */
  get slots(): number {
    this.#slots ??= Math.min(...Array.from(this.#registrations.values(), (one) => one.maxConcurrentTools));
    return this.#slots;
  }

  /** Nothing is registered, no function runs, and no connection is open. */
  get isIdle(): boolean {
    return this.#registrations.size === 0 && this.#held.size === 0 && this.#hasLeft;
  }
  /** Ends its exchange, only while it is idle. */
  close(): void {
    this.#port?.close();
    this.#port = undefined;
  }

  /** Offers Tools. Throws while a signal ends the process, or when the exchange cannot start. */
  register(asked: Omit<Registration, "host" | "finish" | "accepted" | "over" | "isStopping" | "loss">): Registration {
    if (this.#stopping !== undefined) throw closedError();
    this.#port ??= this.#connect();
    const [acceptance, end] = [Promise.withResolvers<string>(), Promise.withResolvers<undefined>()];
    // Whoever waits hears of it. Nobody has to.
    for (const { promise } of [acceptance, end]) promise.catch(() => undefined);
    const registration: HeldRegistration = {
      ...asked,
      host: this,
      finish: (ms, isStop) => this.#finish(registration, ms, isStop),
      accepted: acceptance.promise,
      over: end.promise,
      number: (this.#numbers += 1),
      isAccepted: false,
      acceptance,
      end,
      isClosing: false,
      isStopping: false,
      loss: undefined,
      isRefused: false,
      inContext: nodeAsyncHooks?.AsyncLocalStorage.snapshot() ?? ((work) => work()),
    };
    this.#port.hold(true);
    // TODO: a function that calls process.exit() ends the calls that run without a word. Say which function did it.
    this.#registrations.set(registration.number, registration);
    this.#slots = undefined;
    const { agentId, taskId, tools } = asked;
    this.#port.post({
      type: "register",
      wanted: {
        registration: registration.number,
        agentId,
        taskId,
        tools: Array.from(tools.values(), ({ published }) => published),
      },
    });
    this.#tellSlots();
    return registration;
  }

  async #finish(registration: HeldRegistration, ms: number, isStop: boolean): Promise<void> {
    registration.isClosing = true;
    registration.isStopping ||= isStop;
    const waited = (): Run[] => this.#waited(registration);
    for (const run of waited()) run.endsAt = Math.min(run.endsAt, Date.now() + ms);
    await this.#until(() => waited().length === 0, ms);
    for (const run of waited()) {
      const isRunning = run.state === "running";
      // Before the abort: the error that the abort makes would be the answer that the model reads.
      this.#release(run, isRunning);
      if (isStop && isRunning) registration.log.warn(stoppingLine(run.names));
      run.aborter.abort(new DOMException("This host stopped before the function ended.", "AbortError"));
    }
    const areRead = (): boolean => [...this.#unread.values()].every((run) => run.registration !== registration);
    await this.#until(areRead, this.#timing.host.receiptsMs);
    for (const run of this.#unread.values()) {
      if (run.registration === registration && run.hasValue) registration.log.warn(unheardLine(run.names, run.tookMs));
    }
    this.#remove(registration);
    // The process can end just after: Duale AI then hears of it now, and not by a silence.
    if (isStop || this.#timing.host.lingerMs === 0) await this.leave();
    registration.end.resolve(undefined);
    registration.acceptance.reject(closedError());
  }

  /** Closes the connection that waits for the next registration, and settles once Duale AI heard it. */
  async leave(): Promise<void> {
    const isDone = (): boolean => this.#hasLeft || this.#registrations.size > 0;
    if (isDone()) return;
    this.#port?.post({ type: "leave" });
    await this.#until(isDone, this.#timing.host.muteMs);
  }

  /** What a signal that ends the process asks for: every registration ends, and other hosts get the calls. */
  stop(): Promise<void> {
    this.#stopping ??= this.#stop().finally(() => {
      this.#stopping = undefined;
    });
    return this.#stopping;
  }
  async #stop(): Promise<void> {
    const own = [...this.#registrations.values()];
    const { stopMs } = this.#timing.host;
    const count = own.flatMap((one) => this.#waited(one)).length;
    const calls = count === 1 ? "1 call still runs" : `${count} calls still run`;
    const logs = new Set(own.map(({ log }) => log));
    for (const log of logs)
      log.info(`Stopping: ${count === 0 ? "no call runs" : `${calls}, ${limit(stopMs)} at most`}.`);
    this.#port?.post({ type: "slots", free: 0, stopping: true });
    await Promise.all(own.map((one) => one.finish(stopMs, true)));
    for (const log of logs) log.info("Stopped.");
    for (const { interrupt } of own) interrupt();
  }

  // The exchange

  #connect(): ExchangePort {
    const port = this.#start((error) => {
      // Another one can start: nothing here depends on the one that ended.
      this.#port = undefined;
      this.#hasLeft = true;
      const all = [...this.#registrations.values()];
      // `serveTools()` throws it, and so does an `ask()` that waits for its Tools. Nothing else says it for the others.
      const silent = all.filter(({ isAccepted, taskId }) => isAccepted && taskId !== undefined);
      for (const log of new Set(silent.map(({ log }) => log))) log.error(error.message, { error });
      for (const registration of all) void this.#lose(registration, error, false);
    });
    port.listen((message) => {
      this.#hear(message);
      this.#moved();
    });
    return port;
  }

  #hear(message: ToFunctions): void {
    switch (message.type) {
      case "ask":
        this.#postSlots();
        break;
      case "accepted": {
        const registration = this.#registrations.get(message.registration);
        if (registration === undefined) break;
        registration.isAccepted = true;
        registration.acceptance.resolve(message.agentId);
        break;
      }
      case "refused":
        this.#hearRefused(message);
        break;
      case "closed": {
        const registration = this.#registrations.get(message.registration);
        if (registration === undefined) break;
        for (const run of this.#held.values()) if (run.registration === registration) this.#cancel(run, "task_ended");
        if (!registration.isClosing) void registration.finish(0, false);
        break;
      }
      case "offer":
        this.#hearOffer(message);
        break;
      case "start": {
        const run = this.#held.get(runKey(message));
        // Said again on a new connection, it changes nothing.
        if (run?.state === "offered") this.#take(run);
        break;
      }
      case "stop":
        this.#hearStop(runKey(message), message.reason);
        break;
      case "receipt": {
        const run = this.#unread.get(runKey(message));
        this.#unread.delete(runKey(message));
        if (run !== undefined) this.#settle(run, message.refused_because);
        break;
      }
      case "left":
        this.#hasLeft = true;
        break;
      case "log": {
        const { level, message: line, error } = message;
        const logs = new Set(Array.from(this.#registrations.values(), ({ log }) => log));
        for (const log of logs) log[level](line, ...(error === undefined ? [] : [{ error: unpackError(error) }]));
        break;
      }
    }
  }

  #hearRefused({ registrations, error: packed, sent }: Extract<ToFunctions, { type: "refused" }>): void {
    const refused = registrations.flatMap((number) => this.#registrations.get(number) ?? []);
    const error = unpackError(packed);
    // The others throw it.
    const known = refused.filter(({ isAccepted }) => isAccepted);
    for (const log of new Set(known.map(({ log }) => log))) log.error(error.message);
    for (const [key, { registration, names, tookMs, hasValue }] of this.#unread) {
      if (!hasValue || !refused.includes(registration)) continue;
      // One that left can have counted.
      registration.log.warn(sent.includes(key) ? unheardLine(names, tookMs) : forNothingLine(names, tookMs, null));
    }
    for (const registration of refused) void this.#lose(registration, error, true);
  }
  async #lose(registration: HeldRegistration, error: DualeAIError, isRefused: boolean): Promise<void> {
    registration.loss = error;
    registration.isRefused = isRefused;
    for (const [key, run] of this.#unread) if (run.registration === registration) this.#unread.delete(key);
    const waited = (): Run[] => this.#waited(registration);
    for (const run of waited()) if (run.state !== "running") this.#drop(run);
    const { stopMs } = this.#timing.host;
    for (const run of waited()) run.endsAt = Math.min(run.endsAt, Date.now() + stopMs);
    await this.#until(() => waited().length === 0, stopMs);
    for (const { aborter } of waited()) {
      aborter.abort(new DOMException("Duale AI no longer takes the calls of this host.", "AbortError"));
    }
    this.#remove(registration);
    registration.end.reject(error);
    registration.acceptance.reject(error);
  }

  #hearOffer({ offer, connection, endsAt }: Extract<ToFunctions, { type: "offer" }>): void {
    this.#tellSlots();
    const { tool_call_id: toolCallId, run: number, tool_name: name, task_id: taskId } = offer;
    const registration = this.#registrations.get(offer.registration);
    const tool = registration?.tools.get(name);
    const ids = { tool_call_id: toolCallId, run: number, registration: offer.registration };
    if (
      registration === undefined ||
      tool === undefined ||
      this.#refuses(registration) ||
      // One for a Task alone waits here: often no other host can take it.
      (registration.taskId === undefined && this.#free() === 0)
    ) {
      const message = resultMessage(name, {
        type: "result",
        tool_call_id: toolCallId,
        run: number,
        result: { type: "release", may_have_acted: false },
      });
      this.#port?.post({ type: "ended", ...ids, connection, message }, [message.buffer]);
      return;
    }
    this.#held.set(runKey(offer), {
      offer,
      registration,
      tool,
      names: { tool: name, startedBy: offer.started_by.id, taskId, toolCallId },
      endsAt,
      aborter: new AbortController(),
      state: "offered",
      stopped: undefined,
      isGivenUp: false,
      timer: undefined,
      tookMs: 0,
      hasValue: false,
    });
    this.#port?.post({ type: "confirm", ...ids, connection });
  }

  #hearStop(key: string, reason: ToolRunEndReason): void {
    const sent = this.#unread.get(key);
    // After "moved", a value that left can still be the first.
    if (sent !== undefined && reason !== "moved") {
      this.#unread.delete(key);
      this.#settle(sent, reason);
    }
    const run = this.#held.get(key);
    // A function whose registration is lost keeps the time that `#lose` gives it: another host gets its call meanwhile.
    if (run !== undefined && run.registration.loss === undefined) this.#cancel(run, reason);
  }
  /** Duale AI no longer waits for this run. */
  #cancel(run: Run, reason: ToolRunEndReason): void {
    if (reason === "time_limit" && run.state !== "offered") {
      // The clock of Duale AI came first.
      if (!run.isGivenUp) this.#pass(run);
      return;
    }
    run.stopped = reason;
    if (run.state === "running") {
      run.aborter.abort(new DOMException("Duale AI no longer waits for this call.", "AbortError"));
    } else this.#drop(run);
  }

  // Slots

  #refuses({ isClosing, loss }: HeldRegistration): boolean {
    return isClosing || loss !== undefined;
  }
  #free(): number {
    // Without a registration, no option says how many slots there are.
    if (this.#stopping !== undefined || this.#registrations.size === 0) return 0;
    return Math.max(0, this.slots - this.#held.size);
  }
  /** Once for all that changes in this turn. */
  #tellSlots(): void {
    if (this.#willTellSlots) return;
    this.#willTellSlots = true;
    setTimeout(() => {
      this.#willTellSlots = false;
      if (this.#registrations.size > 0) this.#postSlots();
    }, 0);
  }
  #postSlots(): void {
    this.#port?.post({ type: "slots", free: this.#free(), stopping: this.#stopping !== undefined });
  }

  /** Those that Duale AI still waits for. */
  #waited(of: HeldRegistration): Run[] {
    return [...this.#held.values()].filter(
      ({ registration, stopped, isGivenUp }) => registration === of && stopped === undefined && !isGivenUp,
    );
  }

  // Runs

  /** Duale AI stored the confirmation: no other host has the call. */
  #take(run: Run): void {
    if (this.#refuses(run.registration)) {
      this.#release(run, false);
      return;
    }
    run.state = "waiting";
    run.timer = setTimeout(
      () => {
        this.#pass(run);
      },
      Math.max(0, run.endsAt - Date.now()),
    );
    // Only a registration keeps the process, never a function that goes on after its Task.
    letEndBefore(run.timer);
    this.#queue.push(run);
    this.#turn();
  }
  /**
   * Starts the one that waited longest, while a slot is free. Each one has a turn of its own: a function can hold this
   * thread, and a `stop` that came meanwhile is heard first.
   */
  #turn(): void {
    if (this.#willTurn) return;
    this.#willTurn = true;
    nextTurn(() => {
      this.#willTurn = false;
      const run = this.#running < this.slots ? this.#queue.shift() : undefined;
      if (run === undefined) return;
      this.#turn();
      if (run.state !== "waiting") return;
      // What held this thread held the timer too.
      if (run.endsAt <= Date.now()) this.#pass(run);
      else
        void this.#run(run).finally(() => {
          this.#turn();
        });
    });
  }

  async #run(run: Run): Promise<void> {
    const { offer, registration, tool, names, aborter } = run;
    run.state = "running";
    this.#running += 1;
    const startedAt = performance.now();
    if (offer.run > 1) registration.log.info(againLine(names, offer.run));
    const context: ToolContext = {
      signal: aborter.signal,
      remainingMs: () => Math.max(0, run.endsAt - Date.now()),
      taskId: offer.task_id,
      toolCallId: offer.tool_call_id,
      startedBy: { id: offer.started_by.id },
      correctedBy: offer.corrected_by.map(({ id }) => ({ id })),
    };
    const outcome = await registration.inContext(() =>
      runTool(tool, offer.input, context, { log: registration.log, timing: this.#timing }),
    );
    run.tookMs = performance.now() - startedAt;
    this.#running -= 1;
    this.#drop(run);
    this.#conclude(run, outcome);
    this.#moved();
  }

  /** Decides what leaves once a function ended. It leaves before its line: what the log does can take time. */
  #conclude(run: Run, outcome: Outcome): void {
    const { registration, names, tookMs, stopped } = run;
    const { log, loss, isRefused } = registration;
    if (run.isGivenUp) {
      // The model has its answer already, or another host has the call.
      if (outcome.type !== "value") log.debug(`"${names.tool}" ended after its call.`, { error: outcome.error });
    } else if (loss !== undefined) {
      log.warn(forNothingLine(names, tookMs, isRefused ? null : loss));
    } else if (stopped !== undefined && !(stopped === "moved" && outcome.type === "value")) {
      // A value still counts when it comes before the one of the other host.
      log.warn(forNothingLine(names, tookMs, stopped));
    } else if (outcome.type === "release") {
      this.#send(run, { type: "release", may_have_acted: false });
      logRelease(log, names, outcome.error);
    } else if (outcome.type === "failure") {
      this.#fail(run, outcome.error);
    } else {
      try {
        this.#send(run, { type: "success", output: outcome.output });
        // The log tells it at its receipt: it can still come second.
        run.hasValue = true;
      } catch (tooLong) {
        this.#fail(run, tooLong);
      }
    }
  }
  #fail(run: Run, error: unknown): void {
    this.#send(run, { type: "error", message: formatToolError(error) });
    logFailure(run.registration.log, run.names, run.tookMs, error);
  }

  #send(run: Run, result: ToolHostResult["result"]): void {
    const { tool_call_id, run: number, registration, tool_name: name } = run.offer;
    const message = resultMessage(name, { type: "result", tool_call_id, run: number, result });
    this.#unread.set(runKey(run.offer), run);
    this.#port?.post({ type: "ended", tool_call_id, run: number, registration, connection: null, message }, [
      message.buffer,
    ]);
  }
  /** Gives the call back: another host gets it. The function can go on, and nothing of it counts. */
  #release(run: Run, mayHaveActed: boolean): void {
    this.#send(run, { type: "release", may_have_acted: mayHaveActed });
    clearTimeout(run.timer);
    if (run.state === "running") run.isGivenUp = true;
    else this.#drop(run);
  }
  /** Its slot is free: its function ended, or never starts. */
  #drop(run: Run): void {
    clearTimeout(run.timer);
    run.state = "ended";
    this.#held.delete(runKey(run.offer));
    this.#tellSlots();
  }

  /** The time limit. Nothing leaves: Duale AI closes the call by itself. */
  #pass(run: Run): void {
    const { registration, names, offer } = run;
    const { log } = registration;
    clearTimeout(run.timer);
    if (run.state !== "running") {
      this.#drop(run);
      const running = this.#running;
      log.warn(neverStartedLine(names, offer.remaining_ms, running < this.slots ? null : running));
      return;
    }
    run.aborter.abort(new DOMException("The function gave no answer in time.", "TimeoutError"));
    // Its end says that nothing of it counts.
    if (registration.loss !== undefined) return;
    // Its Task can be over, and nothing else registered.
    const slots = Math.min(this.slots, registration.maxConcurrentTools);
    run.isGivenUp = run.stopped === undefined;
    this.#moved();
    void this.#until(() => run.state === "ended", this.#timing.host.muteMs).then(() => {
      if (run.state !== "ended") log.warn(lateLine(names, offer.remaining_ms, slots));
      else if (run.isGivenUp) log.warn(cancelledLine(names, offer.remaining_ms));
    });
  }

  /** Duale AI said whether a result counted. */
  #settle(run: Run, refused: ToolRunEndReason | null): void {
    if (!run.hasValue) return;
    const { log } = run.registration;
    if (refused === null) log.info(answeredLine(run.names, run.tookMs));
    else if (refused === "unknown") log.warn(unheardLine(run.names, run.tookMs));
    else log.warn(forNothingLine(run.names, run.tookMs, refused));
  }

  // Ends

  /** Whoever waits for the end of the registration does not hear of it here. */
  #remove(registration: HeldRegistration): void {
    if (!this.#registrations.delete(registration.number)) return;
    this.#slots = undefined;
    this.#port?.post({ type: "unregister", registration: registration.number });
    for (const [key, run] of this.#unread) if (run.registration === registration) this.#unread.delete(key);
    if (this.#registrations.size > 0) {
      this.#tellSlots();
      this.#turn();
      return;
    }
    this.#hasLeft = this.#port === undefined;
    // A connection that only waits lets the process end.
    this.#port?.hold(false);
  }

  /** Waits until `isDone()`, which is asked after each event, for `ms` at most. */
  async #until(isDone: () => boolean, ms: number): Promise<void> {
    if (isDone()) return;
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const watcher = (): void => {
      if (isDone()) resolve(undefined);
    };
    this.#watchers.add(watcher);
    await settlesWithin(promise, ms);
    this.#watchers.delete(watcher);
  }
  #moved(): void {
    for (const watcher of [...this.#watchers]) watcher();
  }
}
