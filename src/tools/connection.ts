// One connection to Duale AI: an encrypted WebSocket that carries messages both ways. What they say is the matter of
// `exchange.ts`.
import type { ToolHostMessage } from "../models/bridge.types.js";
import { bridgeToolHostPieceBytesSchema } from "../models/bridge.zod.js";

/**
 * Up to it, a message travels as text. Above it, its bytes travel in pieces of this size, and a shorter one, or an empty
 * one, ends it. A text can pass between two pieces: whole, a long message would hold it back on a slow line, since the
 * encryption sends each message to its end before the next one.
 */
export const PIECE_BYTES = Number(bridgeToolHostPieceBytesSchema.maxValue);
/**
 * What leaves in turn before the next piece waits for the answer to a heartbeat. With more, Duale AI would hear no
 * heartbeat in time on a slow line.
 */
const WINDOW_BYTES = 4 * PIECE_BYTES;
/** Without this code, a goodbye looks like a cut to the other side. */
const GOODBYE = 1000;

export interface ConnectionEvents {
  /** Something came: the connection works. */
  readonly heard: () => void;
  /** One message, as JSON. */
  readonly message: (text: string) => void;
  /**
   * Half of `WINDOW_BYTES` left in turn. A heartbeat now has its answer while the rest leaves: on a slow line, the whole
   * takes longer than a connection may stay silent.
   */
  readonly halfway: () => void;
  /** `WINDOW_BYTES` left in turn: the next piece leaves once this settles. */
  readonly breathe: () => Promise<void>;
  /** Once, whoever ended it. `why` is for the log. */
  readonly ended: (why: string) => void;
}

export class Connection {
  /** Nothing leaves any more. */
  isOver = false;

  readonly #socket: WebSocket;
  readonly #events: ConnectionEvents;
  readonly #left = Promise.withResolvers<undefined>();
  /** What leaves in turn. The first one is on its way. */
  readonly #waiting: (() => Uint8Array<ArrayBuffer> | undefined)[] = [];
  /** The bytes that left in turn since the last `breathe()`. */
  #ahead = 0;

  /** `socket` has just opened: what it gives comes after this. */
  constructor(socket: WebSocket, events: ConnectionEvents) {
    this.#socket = socket;
    this.#events = events;

    // Of the message that comes in pieces. One can end inside a character.
    const decoder = new TextDecoder();
    let text = "";
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", ({ data }: MessageEvent<string | ArrayBuffer>) => {
      events.heard();
      if (typeof data === "string") {
        events.message(data);
        return;
      }
      const hasMore = data.byteLength === PIECE_BYTES;
      text += decoder.decode(data, { stream: hasMore });
      if (hasMore) return;
      events.message(text);
      text = "";
    });
    // Whoever closed it, or after a cut.
    socket.addEventListener("close", ({ code }) => {
      this.close(`WebSocket code ${code}`);
      this.#left.resolve(undefined);
    });
  }

  close(why = ""): void {
    if (this.isOver) return;
    this.isOver = true;
    // TODO: when the other side never answers the goodbye, Node does not end the TCP connection: it stays until that side,
    // or the system, ends it. Its WebSocket has no way to do it.
    this.#socket.close(GOODBYE);
    this.#events.ended(why);
  }
  /** With a goodbye. Settles once Duale AI answered it, or once the encryption waits no longer for this answer. */
  leave(): Promise<undefined> {
    // The short messages that still wait, such as one that says that functions left. Nobody needs a long one any more, and
    // its pieces would mix with those of the message that is on its way.
    for (const still of this.#waiting.splice(1)) {
      const message = still();
      if (message !== undefined && message.byteLength <= PIECE_BYTES) this.sendBytes(message);
    }
    this.close();
    return this.#left.promise;
  }

  /** At once. Above one piece, only the first message may leave so: its pieces must not meet those of another one. */
  send(message: ToolHostMessage): void {
    this.sendBytes(jsonBytes(message));
  }
  sendBytes(message: Uint8Array<ArrayBuffer>): void {
    for (const { data } of partsOf(message)) this.#socket.send(data);
  }

  /** A message that leaves in turn is not whole on its way yet. */
  get hasMore(): boolean {
    return this.#waiting.length > 0;
  }
  /**
   * After the others. Waits for `breathe()` each time that `WINDOW_BYTES` left, whatever the messages: what the system
   * holds back never hides a heartbeat. Once started, a message leaves whole, since its pieces have no name. `still`
   * gives it when it leaves, or undefined when nobody wants it any more.
   */
  sendInTurn(still: () => Uint8Array<ArrayBuffer> | undefined): void {
    if (this.isOver) return;
    this.#waiting.push(still);
    if (this.#waiting.length === 1) void this.#sendWaiting();
  }
  async #sendWaiting(): Promise<void> {
    for (let still = this.#waiting[0]; still !== undefined; still = this.#waiting[0]) {
      const message = still();
      for (const { data, byteLength } of message === undefined ? [] : partsOf(message)) {
        this.#socket.send(data);
        const before = this.#ahead;
        this.#ahead += byteLength;
        if (this.#ahead < WINDOW_BYTES) {
          if (before < WINDOW_BYTES / 2 && this.#ahead >= WINDOW_BYTES / 2) this.#events.halfway();
          continue;
        }
        this.#ahead = 0;
        await this.#events.breathe();
        if (this.isOver) return;
      }
      this.#waiting.shift();
    }
  }
}

/** What travels, each as one message of the WebSocket. */
function* partsOf(
  message: Uint8Array<ArrayBuffer>,
): Generator<{ readonly data: string | Uint8Array<ArrayBuffer>; readonly byteLength: number }> {
  const { byteLength } = message;
  if (byteLength <= PIECE_BYTES) {
    yield { data: new TextDecoder().decode(message), byteLength };
    return;
  }
  for (let at = 0; at <= byteLength; at += PIECE_BYTES) {
    const data = message.subarray(at, at + PIECE_BYTES);
    yield { data, byteLength: data.byteLength };
  }
}

export function jsonBytes(value: object): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify(value));
}
