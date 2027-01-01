// The other end of the connections of hosts: it sends what a test asks for, checks and keeps what each host says, and
// answers each message as the contract says when all goes well. It remembers no Tool Call: what becomes of one is in the
// test.
import { randomBytes } from "node:crypto";
import type { SocketReader, SocketWriter } from "@dualeai/hpke-http/node";
import type { WebSocket } from "ws";
import type {
  ToolHostClosed,
  ToolHostInstruction,
  ToolHostMessage,
  ToolHostResult,
  ToolRegistration,
  ToolRun,
  ToolRunEndReason,
} from "../../dist/models/bridge.types.js";
import { bridgeToolHostInstructionSchema, bridgeToolHostMessageSchema } from "../../dist/models/bridge.zod.js";
import { until } from "./shared.ts";

export type Answers = (message: ToolHostMessage, link: Link) => readonly ToolHostInstruction[];

/** The contract, when all goes well. */
export const usualAnswers: Answers = (message) => {
  switch (message.type) {
    case "hello":
      return [...message.registrations.map(registered), ...message.runs.map(start)];
    case "register":
      return message.registrations.map(registered);
    case "confirm":
      return [start(message)];
    case "result":
      return [receipt(message, null)];
    case "heartbeat":
      return [{ type: "heartbeat", number: message.number, open_circuits: [] }];
    default:
      return [];
  }
};
const registered = ({ registration, tools, tools_id }: ToolRegistration): ToolHostInstruction => ({
  type: "registered",
  registration,
  tools_id: tools_id ?? `set of ${tools?.map(({ tool }) => tool.name).join(" ") ?? "nothing"}`.slice(0, 64),
});
const start = ({ tool_call_id, run }: ToolRun): ToolHostInstruction => ({ type: "start", tool_call_id, run });
export const receipt = (
  { tool_call_id, run }: ToolRun,
  refused_because: ToolRunEndReason | null,
): ToolHostInstruction => ({ type: "receipt", tool_call_id, run, refused_because });

/** What the model asks for. */
export interface CallRequest {
  /** Of a call that had another run before. */
  readonly id?: string;
  readonly tool?: string;
  readonly input?: Record<string, unknown>;
  readonly agentId?: string;
  readonly limitMs?: number;
  readonly run?: number;
  readonly startedBy?: string;
  readonly correctedBy?: readonly string[];
}
/** One run that a host was offered, and what hosts said of it. */
export class ToolCall {
  readonly id: string;
  readonly taskId: string;
  readonly #run: ToolRun;
  readonly #link: Link;
  readonly #said: ToolCalls["said"];

  constructor(run: ToolRun, taskId: string, link: Link, said: ToolCalls["said"]) {
    this.id = run.tool_call_id;
    this.taskId = taskId;
    this.#run = run;
    this.#link = link;
    this.#said = said;
  }
  #isOwn = ({ tool_call_id, run }: ToolRun): boolean =>
    tool_call_id === this.#run.tool_call_id && run === this.#run.run;

  /** From here on, the host counts it among its runs. */
  get isConfirmed(): boolean {
    return this.#said("confirm").some(this.#isOwn);
  }
  /** One for each time that a host sent it. */
  get results(): ToolHostResult["result"][] {
    return this.#said("result")
      .filter(this.#isOwn)
      .map(({ result }) => result);
  }
  /** The first one, once it came. */
  async result(): Promise<ToolHostResult["result"] | undefined> {
    await until(() => this.results.length > 0);
    return this.results[0];
  }
  /** Tells its host that it no longer counts. */
  stop(reason: ToolRunEndReason): void {
    this.#link.say({ type: "stop", ...this.#run, reason });
  }
}

/** What a test reads, in order. */
export interface Entry {
  /** The number of the connection, from 1. */
  readonly link: number;
  readonly message:
    ToolHostMessage | { readonly type: "part" | "opened" } | { readonly type: "ended"; readonly code: number };
}

const PIECE_BYTES = 61_440;
const MESSAGE_BYTES = 4_194_304;
const encoder = new TextEncoder();

/** One connection of a host. */
export class Link {
  readonly number: number;
  /** What the host has on this connection, by its own number. */
  readonly registrations = new Map<number, ToolRegistration>();
  /** Of the host, once it said hello. */
  processId: string | undefined;
  /** It registered something: Duale AI refuses a word about a call before that. */
  hasRegistered = false;
  isOver = false;
  readonly #socket: WebSocket;
  readonly #reader: SocketReader;
  readonly #writer: SocketWriter;
  readonly #pieces: Uint8Array[] = [];
  /** The code of the goodbye of the host. Without one, the standard says 1006. */
  endCode = 1006;

  constructor(number: number, socket: WebSocket, reader: SocketReader, writer: SocketWriter) {
    this.number = number;
    this.#socket = socket;
    this.#reader = reader;
    this.#writer = writer;
  }

  say(message: ToolHostInstruction): void {
    this.write(bridgeToolHostInstructionSchema.parse(message));
    if (message.type === "closed" && message.registration !== null) this.registrations.delete(message.registration);
  }
  /** Also what no version of the SDK knows yet. `between`: a short message behind the first piece of a long one. */
  write(message: object, between?: object): void {
    const bytes = encoder.encode(JSON.stringify(message));
    if (bytes.byteLength <= PIECE_BYTES) {
      this.send(JSON.stringify(message));
      return;
    }
    // A shorter piece is the last one: it is empty when the others hold all.
    for (let at = 0; at <= bytes.byteLength; at += PIECE_BYTES) {
      this.send(bytes.subarray(at, at + PIECE_BYTES));
      if (at === 0 && between !== undefined) this.write(between);
    }
  }
  /** A message as text, or one piece of a long one. */
  send(data: string | Uint8Array): void {
    if (this.isOver) return;
    for (const part of this.#writer.send(data)) this.#socket.send(part);
  }

  /** The message that this part of the connection ends, as JSON, behind a null when it is a piece. */
  *read(data: Uint8Array): Generator<string | null> {
    const event = this.#reader.read(data);
    switch (event?.kind) {
      case "text": {
        const size = Buffer.byteLength(event.text);
        if (size > PIECE_BYTES) throw new Error(`A message of ${size} bytes in one piece`);
        yield event.text;
        break;
      }
      case "binary": {
        const { byteLength } = event.bytes;
        if (byteLength > PIECE_BYTES) throw new Error(`A piece of ${byteLength} bytes`);
        this.#pieces.push(event.bytes);
        yield null;
        if (byteLength === PIECE_BYTES) break;
        const message = Buffer.concat(this.#pieces.splice(0));
        if (message.byteLength <= PIECE_BYTES || message.byteLength > MESSAGE_BYTES) {
          throw new Error(`A message of ${message.byteLength} bytes in pieces`);
        }
        yield message.toString();
        break;
      }
      case "ping":
        this.#socket.send(this.#writer.pong(event.bytes));
        break;
      case "close":
        this.endCode = event.code ?? 1005;
        this.#socket.send(this.#writer.end(event.code));
        this.#socket.close(1000);
        break;
      case "too-long":
        throw new Error("A message that the encryption refuses");
    }
  }

  /** Duale AI says goodbye, and reads no more. */
  end(): void {
    this.isOver = true;
    this.#socket.send(this.#writer.end(1000));
    this.#socket.close(1000);
  }
  /** The network is gone. */
  cut(): void {
    this.isOver = true;
    this.#socket.terminate();
  }
  /** What the host says stays on the way, its goodbye too. */
  hang(): void {
    this.#socket.pause();
  }
  /** What stayed on the way comes. */
  resume(): void {
    this.#socket.resume();
  }
}

export class ToolCalls {
  readonly log: Entry[] = [];
  /** A test puts its own here, to refuse something or to stay silent. */
  answer: Answers = usualAnswers;
  readonly #links: Link[] = [];
  /** The last one of each process. */
  readonly #numbers = new Map<string, number>();
  /** The Tasks that ended. */
  readonly #ended = new Set<string>();

  // What a test reads

  /** The connections that are open. */
  get links(): readonly Link[] {
    return this.#links.filter(({ isOver }) => !isOver);
  }
  /** How many connections were opened so far. */
  get opened(): number {
    return this.#links.length;
  }
  /** What hosts have on the connections that are open. */
  get registrations(): readonly ToolRegistration[] {
    return this.links.flatMap(({ registrations }) => [...registrations.values()]);
  }
  /** The messages of one type that came, in order. */
  readonly said = <Type extends ToolHostMessage["type"]>(type: Type): Extract<ToolHostMessage, { type: Type }>[] =>
    this.log.flatMap(({ message }) =>
      message.type === type ? [message as Extract<ToolHostMessage, { type: Type }>] : [],
    );

  // What a test does

  /** Offers a run on the newest connection that has the Tools of this Agent for this Task. */
  call(taskId: string, request: CallRequest = {}): ToolCall {
    const { agentId = "stock-desk", limitMs = 60_000, run = 1, correctedBy = [] } = request;
    for (const link of this.links.toReversed()) {
      for (const [registration, { agent_id, task_id = taskId }] of link.registrations) {
        if (agent_id !== agentId || task_id !== taskId) continue;
        const offered = { tool_call_id: request.id ?? randomBytes(32).toString("hex"), run };
        link.say({
          type: "offer",
          ...offered,
          registration,
          task_id: taskId,
          tool_name: request.tool ?? "lookup_stock",
          input: (request.input ?? { sku: "sku-1" }) as Record<string, never>,
          remaining_ms: limitMs,
          started_by: { id: request.startedBy ?? "service_account:web-shop" },
          corrected_by: correctedBy.map((id) => ({ id })),
        });
        return new ToolCall(offered, taskId, link, this.said);
      }
    }
    throw new Error(`No host has the Tools of ${agentId} for ${taskId}`);
  }
  /** The Task ends: whatever a host has for it is closed, now and each time that a host registers for it later. */
  end(taskId: string): void {
    this.#ended.add(taskId);
    for (const link of this.links) {
      for (const [registration, { task_id }] of [...link.registrations]) {
        if (task_id === taskId) link.say({ type: "closed", registration, problem: null });
      }
    }
  }
  /** The next answers of this type get lost. */
  lose(type: ToolHostInstruction["type"], count = 1): void {
    const { answer } = this;
    let left = count;
    this.answer = (message, link) => answer(message, link).filter((one) => one.type !== type || (left -= 1) < 0);
  }
  /** Loses every connection. */
  cut(): void {
    for (const link of this.links) link.cut();
  }
  /** Ends every connection: with a problem, at once, and else when the host has another one in its place. */
  close(problem: ToolHostClosed["problem"]): void {
    for (const link of this.links) {
      link.say({ type: "closed", registration: null, problem });
      if (problem !== null) link.end();
    }
  }

  // The connections

  open(socket: WebSocket, reader: SocketReader, writer: SocketWriter): Link {
    const link = new Link(this.opened + 1, socket, reader, writer);
    this.#links.push(link);
    this.#note(link, { type: "opened" });
    return link;
  }
  leave(link: Link): void {
    link.isOver = true;
    this.#note(link, { type: "ended", code: link.endCode });
  }
  /** One message of the outer WebSocket. */
  hear(link: Link, data: Uint8Array): void {
    for (const text of link.read(data)) {
      if (text === null) {
        this.#note(link, { type: "part" });
        continue;
      }
      const message = JSON.parse(text) as ToolHostMessage;
      bridgeToolHostMessageSchema.parse(message);
      this.#keep(link, message);
      this.#note(link, message);
      for (const answer of this.answer(message, link)) {
        link.say(answer);
        const taskId = answer.type === "registered" && link.registrations.get(answer.registration)?.task_id;
        if (taskId && this.#ended.has(taskId)) this.end(taskId);
      }
    }
  }
  #note(link: Link, message: Entry["message"]): void {
    this.log.push({ link: link.number, message });
  }
  #keep(link: Link, message: ToolHostMessage): void {
    // It comes first, and once.
    if ((message.type === "hello") !== (link.processId === undefined)) throw new Error(`"${message.type}" came now`);
    if (message.type === "hello") link.processId = message.process_id;
    if ("number" in message && link.processId !== undefined) {
      const last = this.#numbers.get(link.processId) ?? 0;
      if (message.number <= last) throw new Error(`The number ${message.number} comes after ${last}`);
      this.#numbers.set(link.processId, message.number);
    }
    for (const one of "registrations" in message ? message.registrations : []) {
      link.hasRegistered = true;
      for (const { tool } of one.tools ?? []) {
        const { length } = encoder.encode(JSON.stringify(tool.parameters));
        // Duale AI refuses more, which its schema does not say.
        if (length > 16_384) throw new Error(`The inputs of "${tool.name}" take ${length} bytes`);
      }
      link.registrations.set(one.registration, one);
    }
    if (!link.hasRegistered && (message.type === "confirm" || message.type === "result")) {
      throw new Error(`"${message.type}" came before any Tool`);
    }
    if (message.type === "unregister") link.registrations.delete(message.registration);
  }
}
