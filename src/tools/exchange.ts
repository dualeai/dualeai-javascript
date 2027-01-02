// What one host says to Duale AI, over one connection at a time, for as long as its process lives. It knows no function:
// it speaks to them through a port, so that it goes on when a function keeps their thread busy.
import type { HostTiming } from "../context.js";
import { answerError, CHECK_THE_AGENT, parseJson, refusal, settlesWithin } from "../events/client.js";
import { ClockError, CrowdedError, httpTransport, transportError } from "../events/http-transport.js";
import type { HttpTransport, ServiceKeys, Trust } from "../events/http-transport.js";
import { lost, unreachable } from "../events/transport.js";
import { BusinessError, ConfigurationError, DualeAIAuthError, DualeAIError } from "../exceptions.js";
import type {
  ToolHostHello,
  ToolHostInstruction,
  ToolHostMessage,
  ToolHostSlots,
  ToolCircuit,
  ToolRegistration,
  ToolRun,
} from "../models/bridge.types.js";
import { bridgeToolHostHelloSchema, bridgeToolHostInstructionSchema } from "../models/bridge.zod.js";
import type { ProblemDetails } from "../models/problem-details.types.js";
import { serviceCredentials } from "../platform-token.js";
import type { CredentialProvider } from "../platform-token.js";
import { machineName, nodeCrypto } from "../runtime.js";
import { startEncryption } from "../trusted-roots.js";
import type { Logger } from "../types.js";
import { readWireAround } from "../wire.js";
import { Connection, jsonBytes, PIECE_BYTES } from "./connection.js";
import { packError, runKey } from "./port.js";
import type { Port, ToExchange, ToFunctions, Wanted } from "./port.js";
import { grouped, LARGEST_MESSAGE } from "./serialization.js";

/** What the exchange needs of its process. Plain values: they travel to the thread. */
export interface ExchangeFacts extends Trust {
  readonly token: string;
  readonly timing: HostTiming;
}

interface RegistrationState {
  readonly wanted: Wanted;
  /** Stands for its Tools in `#names`. */
  readonly set: string;
  /** Duale AI took it once: from then on, only a refusal or the end of its Task ends it. */
  isAccepted: boolean;
  /** Its Task ended, as Duale AI said on this connection: only the receipts of its last results can still come. */
  isOver: boolean;
  /** Ends it when Duale AI never takes it. */
  readonly timer: ReturnType<typeof setTimeout>;
}

/** One connection, and what was said on it. */
interface Link {
  readonly id: number;
  readonly connection: Connection;
  /** Duale AI answered one of its registrations. */
  isAnswered: boolean;
  /** The offers of it that the functions' side answered. */
  answered: number;
  /** What Duale AI was last told. */
  slots: ToolHostSlots | undefined;
  /** Settles with the reason of Duale AI, why it was cut, or nothing when another one replaces it or nobody needs it. */
  readonly over: PromiseWithResolvers<string | ProblemDetails | undefined>;
  /** The sets of Tools that travel whole on it, until Duale AI names them. */
  readonly unnamed: Set<string>;
  beatAt: number;
  /** The heartbeat whose answer the messages in turn wait for. */
  breath: { readonly number: number; readonly passed: PromiseWithResolvers<undefined> } | undefined;
  beatTimer: ReturnType<typeof setTimeout> | undefined;
  deadTimer: ReturnType<typeof setTimeout> | undefined;
}

/** The messages that this version knows. */
const INSTRUCTIONS = bridgeToolHostInstructionSchema.options;
/** The bound of Duale AI, in characters. */
const LONGEST_NAME = Number(bridgeToolHostHelloSchema.shape.machine_name.meta()?.maxLength);

/** Speaks for the functions behind `port`. Never ends: without a registration, it waits for the next one. */
export function exchange(port: Port<ToFunctions, ToExchange>, facts: ExchangeFacts): Promise<never> {
  return new Exchange(port, facts).run();
}

class Exchange {
  readonly #port: Port<ToFunctions, ToExchange>;
  readonly #facts: ExchangeFacts;
  readonly #log: Logger;
  readonly #credentials: CredentialProvider;
  #transport: HttpTransport;
  /** Of the last opening. */
  #pskId: string | undefined;
  /** The ID of the token's service account. */
  #identityId = "";

  readonly #processId = crypto.randomUUID();
  /** Of the last `hello` or heartbeat. It never goes back, on any connection. */
  #number = 0;
  /**
   * The name that Duale AI gave to each set of Tools of one Agent: a registration then sends it, not the Tools. They are
   * not kept here: a server can declare others for each Task.
   */
  readonly #names = new Map<string, string>();
  readonly #registrations = new Map<number, RegistrationState>();
  #arrival = Promise.withResolvers<undefined>();
  /** Each run that this host has, from its confirmation until Duale AI no longer counts it here. */
  readonly #runs = new Map<string, { readonly run: ToolRun; readonly registration: number }>();
  /** The messages of the runs that ended, until their receipts. */
  readonly #results = new Map<
    string,
    { readonly message: Uint8Array<ArrayBuffer>; readonly registration: number; hasLeft: boolean }
  >();

  /** What the functions' side last said, or 0 while it does not answer. */
  #free = 0;
  #isStopping = false;
  /** Runs, or has run out, while the functions' side owes an answer. */
  #muteTimer: ReturnType<typeof setTimeout> | undefined;

  #links = 0;
  /** The last one that said `hello`. */
  #link: Link | undefined;
  /** Runs while a connection without a registration waits for the next one. */
  #lingerTimer: ReturnType<typeof setTimeout> | undefined;
  /** The Tools that Duale AI last said it calls no more for a while. */
  #openCircuits: ReadonlySet<string> = new Set();

  /** The tries in a row that brought no answer to a registration. */
  #failures = 0;
  /** The openings in a row that only a WebSocket did not pass. */
  #blocked = 0;
  /** Why the last try failed. */
  #trouble: DualeAIError | undefined;
  #outage: { readonly since: number; isSaid: boolean } | undefined;

  constructor(port: Port<ToFunctions, ToExchange>, facts: ExchangeFacts) {
    this.#port = port;
    this.#facts = facts;
    const log =
      (level: keyof Logger) =>
      (message: string, details?: object): void => {
        const error = details !== undefined && "error" in details ? details.error : undefined;
        port.post({ type: "log", level, message, ...(error instanceof DualeAIError && { error: packError(error) }) });
      };
    this.#log = { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") };
    this.#credentials = serviceCredentials(
      () => facts.endpoint,
      () => facts.token,
      this.#log,
      // The tries share one exchange. One whose answer got lost ends during the second try, and the third one asks again.
      1.5 * facts.timing.openMs,
    );
    this.#transport = this.#newTransport();
    port.listen((message) => {
      this.#take(message);
    });
  }

  /** Keeps one connection open while there is a registration and a while after the last one, and tries again for ever. */
  async run(): Promise<never> {
    for (;;) {
      if (this.#registrations.size === 0) this.#works();
      while (this.#registrations.size === 0) await this.#arrival.promise;
      let start = performance.now();
      let error: DualeAIError;
      try {
        const link = await this.#open();
        this.#use(link);
        const end = await link.over.promise;
        // At once: no offer comes before the next one is ready, and this one works until then.
        if (end === undefined) continue;
        this.#outage ??= { since: performance.now(), isSaid: false };
        if (typeof end === "string") {
          this.#log.debug(`The connection to Duale AI was cut: ${end}.`);
          if (link.isAnswered) {
            await this.#rest();
            continue;
          }
          error = unreachable(this.#facts.endpoint, "the connection was cut before an answer", undefined);
        } else error = answerError(end.status, end);
        // The life of the connection is no part of the wait.
        start = performance.now();
      } catch (caught) {
        error = transportError(caught, this.#facts);
      }
      await this.#fail(this.#named(error), start);
    }
  }

  // What the functions' side says

  #take(message: ToExchange): void {
    // Its thread is not held.
    clearTimeout(this.#muteTimer);
    this.#muteTimer = undefined;
    switch (message.type) {
      case "register":
        this.#add(message.wanted);
        break;
      case "unregister": {
        const isOver = this.#registrations.get(message.registration)?.isOver;
        if (this.#forget(message.registration) && !isOver) this.#unregister(message.registration);
        this.#linger();
        break;
      }
      case "leave":
        this.#leave();
        break;
      case "slots":
        this.#free = message.free;
        this.#isStopping = message.stopping;
        this.#tellSlots();
        break;
      case "confirm":
        this.#confirm(message);
        break;
      case "ended":
        this.#end(message);
        break;
    }
  }

  #add(asked: Wanted): void {
    // In few bytes: the names are never forgotten. Another Agent has another one for the same Tools.
    const text = JSON.stringify([asked.agentId, asked.tools]);
    const hash = nodeCrypto?.createHash("sha256");
    hash?.update(text);
    const set = hash?.digest("hex") ?? text;
    // Many Tasks at once can offer the same Tools: they are kept once.
    const same = Array.from(this.#registrations.values()).find((other) => other.set === set);
    const wanted = same === undefined ? asked : { ...asked, tools: same.wanted.tools };
    const { acceptMs } = this.#facts.timing;
    const timer = setTimeout(() => {
      this.#refuse([registration], this.#trouble ?? this.#unanswered(acceptMs));
      this.#unregister(wanted.registration);
    }, acceptMs);
    const registration: RegistrationState = { wanted, set, isAccepted: false, isOver: false, timer };
    this.#registrations.set(wanted.registration, registration);
    clearTimeout(this.#lingerTimer);
    if (this.#link?.connection.isOver === false) {
      this.#register(this.#link, registration);
      // A connection that waited can be dead, and nobody knows: after a rest, the heartbeat that this asks for leaves at
      // once, and without an answer, another connection soon replaces this one.
      this.#planBeat(this.#link);
    }
    this.#arrival.resolve(undefined);
    this.#arrival = Promise.withResolvers();
  }

  /** Its results go with it: nobody waits for their receipts any more. */
  #forget(number: number): boolean {
    const registration = this.#registrations.get(number);
    if (registration === undefined) return false;
    clearTimeout(registration.timer);
    this.#registrations.delete(number);
    for (const held of [this.#runs, this.#results]) {
      for (const [key, { registration: own }] of held) if (own === number) held.delete(key);
    }
    return true;
  }

  /** Ends these registrations with an error: each call that waits for one throws, or its functions soon end. */
  #refuse(refused: readonly RegistrationState[], error: DualeAIError): void {
    const sent = [...this.#results].flatMap(([key, { hasLeft }]) => (hasLeft ? key : []));
    const registrations = refused.map(({ wanted }) => wanted.registration).filter((number) => this.#forget(number));
    if (registrations.length > 0) this.#port.post({ type: "refused", registrations, error: packError(error), sent });
    // A connection where this happened does not wait for the next registration.
    this.#leave();
  }

  /** Without a registration, the connection waits for the next one. */
  #linger(): void {
    if (this.#registrations.size > 0) return;
    clearTimeout(this.#lingerTimer);
    this.#lingerTimer = setTimeout(() => {
      this.#leave();
    }, this.#facts.timing.lingerMs);
  }
  /** Without a registration, closes the connection. */
  #leave(): void {
    if (this.#registrations.size > 0) return;
    clearTimeout(this.#lingerTimer);
    this.#link?.over.resolve(undefined);
    void Promise.resolve(this.#link?.connection.leave()).then(() => {
      this.#port.post({ type: "left" });
    });
  }

  #confirm({ connection, registration, tool_call_id, run }: Extract<ToExchange, { type: "confirm" }>): void {
    const link = this.#link;
    if (link?.id !== connection || link.connection.isOver) {
      // An offer dies with its connection: `hello` does not name it, so Duale AI offers the call again. The functions' side
      // cannot know that.
      this.#port.post({ type: "stop", tool_call_id, run, reason: "moved" });
      return;
    }
    link.answered += 1;
    this.#runs.set(runKey({ tool_call_id, run }), { run: { tool_call_id, run }, registration });
    link.connection.send({ type: "confirm", tool_call_id, run });
    // The first run makes the heartbeats closer.
    if (this.#runs.size === 1) this.#planBeat(link);
  }

  #end({ message, connection, registration, ...run }: Extract<ToExchange, { type: "ended" }>): void {
    const link = this.#link;
    if (connection !== null) {
      // An offer that this host does not take counts on its own connection only.
      if (link?.id !== connection) return;
      link.answered += 1;
      link.connection.sendBytes(message);
      return;
    }
    if (!this.#registrations.has(registration)) return;
    const key = runKey(run);
    this.#results.set(key, { message, registration, hasLeft: false });
    if (link !== undefined) this.#sendResult(link, key);
  }

  // What this host says

  /**
   * The first message of a connection. Nothing waits between the end of the old connection and here, so that the numbers
   * and the runs are true.
   */
  #use(link: Link): void {
    this.#link?.connection.close();
    this.#link = link;
    const hello: ToolHostHello = {
      type: "hello",
      process_id: this.#processId,
      machine_name: machineName().slice(0, LONGEST_NAME),
      number: (this.#number += 1),
      registrations: [],
      runs: this.#runsNow(),
    };
    let size = jsonBytes(hello).byteLength;
    const later: RegistrationState[] = [];
    for (const registration of this.#registrations.values()) {
      // Named again, it needs `unregister`, unless Duale AI closes it again.
      registration.isOver = false;
      const named = this.#wireOf(link, registration);
      size += jsonBytes(named).byteLength + 1;
      // One that Duale AI took is over when `hello` does not name it.
      if (registration.isAccepted || size <= PIECE_BYTES) hello.registrations.push(named);
      else later.push(registration);
    }
    link.connection.send(hello);
    this.#tellSlots();
    link.beatAt = performance.now();
    this.#planBeat(link);
    for (const registration of later) this.#register(link, registration);
    for (const key of this.#results.keys()) this.#sendResult(link, key);
    this.#leave();
  }

  #wireOf(link: Link, { wanted, set }: RegistrationState): ToolRegistration {
    const { registration, taskId } = wanted;
    const [first, ...others] = wanted.tools;
    const name = link.unnamed.has(set) ? undefined : this.#names.get(set);
    if (name === undefined) link.unnamed.add(set);
    return {
      registration,
      agent_id: this.#agentOf(wanted),
      ...(taskId !== undefined && { task_id: taskId }),
      ...(name !== undefined ? { tools_id: name } : first !== undefined && { tools: [first, ...others] }),
    };
  }
  /** The service account supplied with an Agent has the ID of this Agent. */
  #agentOf({ agentId }: Wanted): string {
    return agentId ?? this.#identityId;
  }
  #runsNow(): ToolRun[] {
    return Array.from(this.#runs.values(), ({ run }) => run);
  }

  #register(link: Link, registration: RegistrationState): void {
    // The same Tools, whole for many Tasks at once, would hold the heartbeats back. When their turn comes, they can have
    // their name.
    const isAgain = link.unnamed.has(registration.set);
    const written = (): Uint8Array<ArrayBuffer> =>
      jsonBytes({ type: "register", registrations: [this.#wireOf(link, registration)] });
    const message = written();
    if (message.byteLength <= LARGEST_MESSAGE) {
      if (isAgain || message.byteLength > PIECE_BYTES) link.connection.sendInTurn(written);
      else link.connection.sendBytes(message);
      return;
    }
    const text = `These Tools take ${grouped(message.byteLength)} bytes, and Duale AI takes at most ${grouped(LARGEST_MESSAGE)}: shorten their descriptions and their inputs, or declare fewer Tools.`;
    this.#refuse([registration], new ConfigurationError(text, {}));
  }
  #unregister(registration: number): void {
    const message: ToolHostMessage = { type: "unregister", registration };
    // A long "register" can still wait for its turn, and would come after this.
    this.#link?.connection.sendInTurn(() => jsonBytes(message));
  }
  /** Once on each connection, unless it is over before its turn. */
  #sendResult(link: Link, key: string): void {
    link.connection.sendInTurn(() => {
      const result = this.#results.get(key);
      if (result !== undefined) result.hasLeft = true;
      return result?.message;
    });
  }

  // Heartbeats

  #planBeat(link: Link): void {
    clearTimeout(link.beatTimer);
    if (link.connection.isOver) return;
    const { busyMs, idleMs } = this.#facts.timing;
    const next = link.beatAt + (this.#runs.size > 0 || this.#isAwaited ? busyMs : idleMs);
    link.beatTimer = setTimeout(
      () => {
        this.#beat(link);
      },
      Math.max(0, next - performance.now()),
    );
  }

  #heartbeat(): Uint8Array<ArrayBuffer> {
    this.#number += 1;
    return jsonBytes({ type: "heartbeat", number: this.#number, runs: this.#runsNow() });
  }
  #beat(link: Link, message = this.#heartbeat()): void {
    const { deadMs, deadLargeMs } = this.#facts.timing;
    if (message.byteLength <= PIECE_BYTES) link.connection.sendBytes(message);
    // Written again when its turn comes: its number and its runs are those of that moment.
    else link.connection.sendInTurn(() => this.#heartbeat());
    link.beatAt = performance.now();
    // What left without a pause and has no answer can still be on the way: this one, results, and whole Tools.
    let waiting = message.byteLength;
    for (const { message } of this.#results.values()) waiting += message.byteLength;
    for (const one of this.#registrations.values()) {
      if (link.unnamed.has(one.set)) waiting += jsonBytes(this.#wireOf(link, one)).byteLength;
    }
    const isBehind = link.connection.hasMore || waiting > PIECE_BYTES;
    // Counted from the first heartbeat without an answer.
    const wait = isBehind ? deadLargeMs : deadMs;
    link.deadTimer ??= setTimeout(() => {
      link.connection.close("no answer to a heartbeat");
    }, wait);
    this.#port.post({ type: "ask" });
    this.#expectAnswer();
    this.#planBeat(link);
  }
  /**
   * One that passes between two pieces. Undefined with the names of many calls: it would need a turn of its own, after the
   * message that is on its way, and the timer sends the next one.
   */
  #shortHeartbeat(): Uint8Array<ArrayBuffer> | undefined {
    const message = this.#heartbeat();
    return message.byteLength <= PIECE_BYTES ? message : undefined;
  }
  /** The answer to an earlier heartbeat does not count: it would let the pieces pile up. */
  async #breathe(link: Link): Promise<void> {
    const message = this.#shortHeartbeat();
    if (message === undefined) return;
    const passed = Promise.withResolvers<undefined>();
    link.breath = { number: this.#number, passed };
    this.#beat(link, message);
    await passed.promise;
  }

  // Free slots

  /** A process that does not answer has no free slot any more: its functions would only wait. */
  #expectAnswer(): void {
    this.#muteTimer ??= setTimeout(() => {
      this.#free = 0;
      this.#tellSlots();
    }, this.#facts.timing.muteMs);
  }
  /** The offers of the whole connection: Duale AI knows by itself those on their way. */
  #tellSlots(): void {
    const link = this.#link;
    if (link === undefined) return;
    const [allowed, stopping] = [link.answered + this.#free, this.#isStopping];
    if (link.slots?.offers_allowed === allowed && link.slots.stopping === stopping) return;
    link.slots = { type: "slots", offers_allowed: allowed, stopping };
    link.connection.send(link.slots);
  }

  // What Duale AI says

  #hear(link: Link, text: string): void {
    let instruction: ToolHostInstruction;
    try {
      const json = parseJson(text, "a message") as { readonly type?: unknown };
      const schema = INSTRUCTIONS.find((one) => one.shape.type.value === json.type);
      // A message of a later version.
      if (schema === undefined) return;
      // Only an offer has an `input`: the arguments of its call.
      instruction = readWireAround<ToolHostInstruction>(schema, json, `"${String(json.type)}"`, ["input"]);
    } catch (error) {
      // An offer that nobody confirms goes to another host.
      if (error instanceof DualeAIError) this.#log.error(error.message);
      return;
    }
    switch (instruction.type) {
      case "registered":
        this.#hearRegistered(link, instruction.registration, instruction.tools_id);
        break;
      case "offer": {
        const endsAt = Date.now() + instruction.remaining_ms;
        this.#port.post({ type: "offer", connection: link.id, endsAt, offer: instruction });
        this.#expectAnswer();
        break;
      }
      case "start":
        this.#port.post(instruction);
        break;
      case "stop":
        // Named again, it would bring the same `stop` back.
        this.#runs.delete(runKey(instruction));
        // A value still counts when it comes before the one of the other host.
        if (instruction.reason !== "moved") this.#results.delete(runKey(instruction));
        this.#port.post(instruction);
        break;
      case "receipt":
        this.#runs.delete(runKey(instruction));
        this.#results.delete(runKey(instruction));
        this.#port.post(instruction);
        break;
      case "heartbeat":
        if (link.breath !== undefined && instruction.number >= link.breath.number)
          link.breath.passed.resolve(undefined);
        this.#hearCircuits(instruction.open_circuits);
        break;
      case "heartbeat_request":
        this.#beat(link);
        break;
      case "closed":
        this.#hearClosed(link, instruction.registration, instruction.problem);
        break;
    }
  }

  #hearRegistered(link: Link, number: number, toolsId: string | null): void {
    link.isAnswered = true;
    const registration = this.#registrations.get(number);
    if (registration === undefined) return;
    this.#works();
    // Duale AI does not know this name: it asks for the Tools themselves. The next connection says the name again: "hello"
    // would hold the Tools once for each Task.
    if (toolsId === null) {
      link.unnamed.add(registration.set);
      this.#register(link, registration);
      return;
    }
    link.unnamed.delete(registration.set);
    this.#names.set(registration.set, toolsId);
    clearTimeout(registration.timer);
    registration.isAccepted = true;
    this.#port.post({ type: "accepted", registration: number, agentId: this.#agentOf(registration.wanted) });
  }

  #hearClosed(link: Link, number: number | null, problem: ProblemDetails | null): void {
    if (number === null) {
      // Without a problem, this one works until the next one is open.
      link.over.resolve(problem ?? undefined);
      if (problem !== null) link.connection.close();
      this.#leave();
      return;
    }
    const registration = this.#registrations.get(number);
    if (registration === undefined) return;
    if (problem === null) this.#endTask(registration);
    else this.#refuse([registration], this.#named(this.#meaningOf(problem, registration)));
  }
  /** The registration goes once the functions' side has what it waits for. */
  #endTask(registration: RegistrationState): void {
    registration.isOver = true;
    const { registration: number } = registration.wanted;
    for (const [key, run] of this.#runs) if (run.registration === number) this.#runs.delete(key);
    this.#port.post({ type: "closed", registration: number });
  }

  #hearCircuits(open: readonly ToolCircuit[]): void {
    const now = new Set<string>();
    for (const { agent_id, tool_name, remaining_ms } of open) {
      const key = JSON.stringify([agent_id, tool_name]);
      now.add(key);
      if (this.#openCircuits.has(key)) continue;
      const seconds = Math.ceil(remaining_ms / 1_000);
      this.#log.warn(
        `"${tool_name}" gets no call for ${seconds} s on this host: several runs in a row gave no result.`,
      );
    }
    this.#openCircuits = now;
  }

  // Opening

  async #open(): Promise<Link> {
    const { openMs, openLateMs, lasting } = this.#facts.timing;
    // This one counts only when it ends at its WebSocket.
    const blocked = this.#blocked;
    this.#blocked = 0;
    await this.#within(openMs, (signal) => this.#transport.prepare("http-bridge", signal));
    const { token, answer } = await this.#within(this.#failures + 1 < lasting ? openMs : openLateMs, (signal) =>
      this.#transport.connect("http-bridge", ({ tenantId }) => `/v1/hpke/tenants/${tenantId}/tool-hosts`, signal),
    );
    this.#pskId = token.pskId;
    this.#identityId = token.identityId;
    if (answer === null) throw await this.#whyNobody(blocked + 1);
    if (answer instanceof Response) throw refusal(answer, await answer.text(), false);

    const connection = new Connection(answer, {
      heard: () => {
        clearTimeout(link.deadTimer);
        link.deadTimer = undefined;
      },
      message: (text) => {
        this.#hear(link, text);
      },
      halfway: () => {
        const message = this.#shortHeartbeat();
        if (message !== undefined) this.#beat(link, message);
      },
      breathe: () => this.#breathe(link),
      ended: (why) => {
        for (const timer of [link.beatTimer, link.deadTimer]) clearTimeout(timer);
        link.breath?.passed.resolve(undefined);
        link.over.resolve(why);
      },
    });
    const link: Link = {
      id: (this.#links += 1),
      connection,
      isAnswered: false,
      answered: 0,
      slots: undefined,
      over: Promise.withResolvers(),
      unnamed: new Set(),
      beatAt: 0,
      breath: undefined,
      beatTimer: undefined,
      deadTimer: undefined,
    };
    return link;
  }

  /** A WebSocket does not say why it did not open. An ordinary request does: the key of the service, read again. */
  async #whyNobody(blocked: number): Promise<DualeAIError> {
    this.#forgetKey();
    await this.#within(this.#facts.timing.openMs, (signal) => this.#transport.prepare("http-bridge", signal));
    this.#blocked = blocked;
    // All is well there. One answer proves nothing: it can come from another machine than the refusal.
    const message =
      blocked === 1
        ? "Duale AI did not accept the connection."
        : `SDK Tools need a WebSocket connection to ${this.#facts.endpoint}, and something on the way refuses it or never answers. Ordinary requests pass. Ask whoever runs the proxy or the firewall to let WebSocket connections pass to this address, or to leave it out of TLS inspection.`;
    return lost(message, undefined);
  }
  #forgetKey(): void {
    this.#transport.close();
    this.#transport = this.#newTransport();
  }
  #newTransport(): HttpTransport {
    // Not those of the credential, which outlive this transport: a new one reads the key of the service again.
    const keys: ServiceKeys = new Map();
    return httpTransport({
      trust: async () => {
        // The thread has its own copy, which checks the key.
        await startEncryption();
        return this.#facts;
      },
      agentId: () => undefined,
      credentials: { ...this.#credentials, keys: () => keys },
    });
  }

  /** Gives `work` this long. Its signal then aborts with the error of an address that does not answer. */
  async #within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const late = new AbortController();
    const timer = setTimeout(() => {
      late.abort(this.#unanswered(ms));
      // The encryption goes on with a read of the key that nobody waits for, and the next try would wait for the same one.
      this.#forgetKey();
    }, ms);
    try {
      return await work(late.signal);
    } catch (error) {
      // The exchange of an earlier try ended first.
      if (error instanceof DOMException && error.name === "TimeoutError") throw this.#unanswered(ms);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  #unanswered(ms: number): DualeAIError {
    return unreachable(this.#facts.endpoint, `no answer in ${ms / 1_000} s`, undefined);
  }

  // Failures

  /** Decides who is concerned, then waits before the next try. */
  async #fail(error: DualeAIError, start: number): Promise<void> {
    if (error instanceof DualeAIAuthError && this.#pskId !== undefined) this.#credentials.refused(this.#pskId);
    const all = [...this.#registrations.values()];
    const isFinal = error instanceof DualeAIAuthError || error instanceof ConfigurationError;
    // What Duale AI once took was right: a clock is soon set, and the next try can pass.
    const isOurs = error instanceof ClockError || error instanceof BusinessError;
    this.#refuse(isFinal ? all : isOurs ? all.filter(({ isAccepted }) => !isAccepted) : [], error);
    if (this.#registrations.size === 0) return;

    this.#failures += 1;
    this.#trouble = error;
    this.#outage ??= { since: start, isSaid: false };
    this.#tellOutage(error);
    const { triesMs, spreadMs, lasting } = this.#facts.timing;
    const longest = triesMs.at(-1) ?? 0;
    const usual = triesMs[this.#failures - 1] ?? longest;
    const spread = this.#failures < lasting ? 0 : Math.random() * spreadMs;
    const seconds = error instanceof CrowdedError ? error.askedSeconds : error.problemDetails?.retryAfterSeconds;
    // Never longer: Duale AI gives the calls of a host that is quiet for 10 seconds to another one.
    const ms =
      Math.min(Math.max(usual + spread, (seconds ?? 0) * 1_000), longest + spreadMs) - (performance.now() - start);
    await new Promise((resolve) => setTimeout(resolve, Math.max(ms, 0)));
  }

  /** One line for one outage: at once when this host never worked, else when it lasts. */
  #tellOutage(error: DualeAIError): void {
    if (this.#outage === undefined || this.#outage.isSaid) return;
    // Only a registration that Duale AI took gives a name.
    if (this.#names.size > 0 && this.#failures < this.#facts.timing.lasting) return;
    // The next try says whether a WebSocket cannot pass.
    if (this.#blocked === 1) return;
    this.#outage.isSaid = true;
    this.#log.warn(`${error.message} Trying again.`);
  }
  /** Duale AI answered a registration, or nobody needs an answer: the next outage is another one. */
  #works(): void {
    if (this.#outage?.isSaid && this.#registrations.size > 0) {
      const seconds = Math.round((performance.now() - this.#outage.since) / 1_000);
      this.#log.info(`Duale AI answers again, after ${seconds} s.`);
    }
    this.#outage = undefined;
    this.#failures = 0;
    this.#blocked = 0;
    this.#trouble = undefined;
  }

  /** A registration waits for its answer. */
  get #isAwaited(): boolean {
    return Array.from(this.#registrations.values()).some(({ isAccepted }) => !isAccepted);
  }

  /** Before a new connection in place of one that was cut. A registration that comes meanwhile does not wait. */
  async #rest(): Promise<void> {
    const { backBusyMs, backIdleMs } = this.#facts.timing;
    const [from, to] = this.#runs.size > 0 || this.#results.size > 0 || this.#isAwaited ? backBusyMs : backIdleMs;
    await settlesWithin(this.#arrival.promise, from + Math.random() * (to - from));
  }

  /** The error for whoever declared the Tools of this registration. */
  #meaningOf(problem: ProblemDetails, { wanted }: RegistrationState): DualeAIError {
    const errors = (problem.errors ?? []).map((one) => ({ ...one, field: this.#placeOf(one.field, wanted) }));
    const error = answerError(problem.status, { ...problem, errors });
    if (problem.status !== 403) return error;
    const agent = this.#agentOf(wanted);
    return new DualeAIAuthError(
      `The token that ends in ${this.#facts.token.slice(-4)} may not host Tools for Agent ${agent}: it needs agent:register_tools. ${CHECK_THE_AGENT}`,
      error,
    );
  }
  /** `registrations[0].tools[3].tool.parameters` becomes `"refund" parameters`: nobody counts their Tools. */
  #placeOf(field: string | null | undefined, { tools }: Wanted): string | null {
    const found = /registrations\[\d+\]\.tools\[(\d+)\]\.(?:tool\.)?(.+)$/.exec(field ?? "");
    const tool = tools[Number(found?.[1])]?.tool.name;
    return found === null || tool === undefined ? (field ?? null) : `"${tool}" ${found[2] ?? ""}`;
  }
  /** Names the token that Duale AI refuses, for whoever reads the log of a host: by its last characters alone. */
  #named(error: DualeAIError): DualeAIError {
    if (error.problemDetails?.status !== 401) return error;
    const { endpoint, token } = this.#facts;
    return new DualeAIAuthError(
      `Duale AI at ${endpoint} refuses the token that ends in ${token.slice(-4)}: it was cut, has ended, was revoked, or belongs to a deleted account or another environment.`,
      error,
    );
  }
}
