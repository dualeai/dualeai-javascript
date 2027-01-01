// A platform on this computer: it issues credentials and opens each encrypted request as Duale AI does.
import { createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  type AdmittedSocket,
  type Admitted,
  type Header,
  HpkeError,
  initialize,
  MAX_CLIENT_MESSAGE,
  REQUEST_MEDIA_TYPE,
  RefusalError,
  RequestStart,
  RESPONSE_MEDIA_TYPE,
  Server,
  StartReader,
} from "@dualeai/hpke-http/node";
import { type WebSocket, WebSocketServer } from "ws";
import type { Service } from "../../dist/events/transport.js";
import { platformTokenPlatformTokenIssueRequestSchema } from "../../dist/models/platform-token.zod.js";
import { KEYS, type SignedKey } from "./keys.ts";
import { problem, USER_AGENT } from "./shared.ts";
import { type Link, ToolCalls } from "./tool-calls.ts";

/** One request that the platform opened. */
export interface Received {
  readonly service: Service;
  readonly method: string;
  /** With its query. */
  readonly path: string;
  /** Without the time of the caller, which the encryption adds. */
  readonly headers: Readonly<Record<string, string>>;
  /** Read from JSON. Undefined when the request has no body. */
  readonly body: unknown;
  /** Whom its credential speaks for, such as `service_account:stock-desk`. */
  readonly identity: string;
}
export type Answer =
  | { status: number; json?: unknown; headers?: Record<string, string> }
  /** Each string is one whole block, such as `id: 1\ndata: {}\n\n`. An iterable that throws cuts the connection. */
  | { events: AsyncIterable<string> | Iterable<string> }
  /** The connection is lost after the request arrived. */
  | { cut: true };

/** One HTTP request as anybody on the way sees it: an exchange, a key, an encrypted request, or a part of a file. */
export interface OuterRequest {
  /** Names its connection. */
  readonly port: number | undefined;
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}
export type OuterAnswer =
  | { readonly status: number; readonly headers?: Record<string, string>; readonly body?: string | Uint8Array }
  /** The connection is lost after the request arrived. */
  | { readonly cut: true }
  /**
   * A WebSocket opens and brings these frames. Then it closes, or nothing more comes. A foreign one says that it does not
   * know what the SDK speaks.
   */
  | { readonly frames: readonly string[]; readonly closes: boolean | number; readonly isForeign?: true };

type Interceptor = (request: OuterRequest) => OuterAnswer | undefined | Promise<OuterAnswer | undefined>;

export interface Platform {
  /** `https://platform.test` in this process, or the real address with a certificate. */
  readonly endpoint: string;
  /** The file of the root that signed the key of each service. Without it, the SDK trusts only Duale AI's own roots. */
  readonly trustedRootsFile: string;
  /**
   * Where it listens. Without a certificate, it reads `<address>/<host>/<path>` as `https://<host>/<path>`, and a browser
   * asks there.
   */
  readonly address: string;
  /** A token of the service account supplied with the Agent `stock-desk`. No other platform accepts it. */
  readonly token: string;
  /** A token of any other service account of the same Tenant. */
  tokenOf(serviceAccountId: string): string;
  /** The connections of the hosts, and the Tool Calls that they get. */
  readonly toolCalls: ToolCalls;
  /** Each opened request, in order. */
  readonly received: Received[];
  /** Each HTTP request, in order. `https://storage.test` is the file storage: it takes every `PUT`. */
  readonly outer: OuterRequest[];
  /** A string is the path without its query, a pattern reads all of it. The last answer given for a path wins. */
  on(
    service: Service,
    method: string,
    path: string | RegExp,
    answer: (request: Received) => Answer | Promise<Answer>,
  ): void;
  /** Answers in the place of the platform, as a proxy on the way would, each time that `answer` gives something. */
  intercept(answer: Interceptor): void;
  /** Forgets every credential issued so far. The service token still gives a new one. */
  revoke(): void;
  /** Every service changes its key, and forgets the earlier one at once. The root that signed them stays. */
  rotateKey(): void;
  /** How far the clock of this computer is ahead of the one of the platform. Negative: behind. */
  clockSkew(ms: number): void;
  stop(): Promise<void>;
}

const TENANT = "acme";
/** The Tasks of the Agent `stock-desk`. */
export const TASKS = "/v1/hpke/tenants/acme/agents/stock-desk/tasks";
const NONCE = "nonce-1";
/** Where a host opens its WebSocket. The status 101 of a route lets it in, as the first one does. */
const HOSTS_PATH = `/v1/hpke/tenants/${TENANT}/tool-hosts`;
/** What a test gives as `accessToken` for a person. The proof that goes with it is `<method> <url> <nonce>`. */
export const ACCESS_TOKEN = "person-access-token";
const SERVICES: readonly Service[] = ["http-bridge", "libraries", "analytics"];
const encoder = new TextEncoder();
/** Those of the runtime. A test can start several platforms, and stop them in any order. */
const { fetch: realFetch, WebSocket: RealSocket } = globalThis;

const ROOT = new URL("root.public.pem", import.meta.url);
/** `roots` as the module that a copy of the package imports in the place of Duale AI's roots. A page reads no file. */
export function shippedRootsModule(roots: string): string {
  return `export default ${JSON.stringify(roots)};\n`;
}
/** The module of the root of the platform. */
export const SHIPPED_ROOT_MODULE = shippedRootsModule(readFileSync(ROOT, "utf8"));

/** What a key GET answers: the bytes in the PEM text of a record. */
export function recordOf(keyRecord: string): Uint8Array {
  return Buffer.from(keyRecord.replace(/-----.*-----/g, ""), "base64");
}

/** An address where nobody listens. */
export async function nowhere(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return `https://127.0.0.1:${port}`;
}

async function readAll(request: IncomingMessage): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

/** A refusal with the words of Duale AI, outside the encryption. */
export function refused(status: number, code: string, detail: string): OuterAnswer {
  return { status, body: JSON.stringify(problem(status, code, detail)) };
}

/** With `tls`, another process reaches it as it reaches Duale AI. */
export async function startPlatform(tls?: { readonly key: string; readonly cert: string }): Promise<Platform> {
  // The settings of the developer who runs the tests, or of the test before, decide nothing.
  for (const name of ["DUALEAI_TOKEN", "DUALEAI_AGENT_ID", "DUALEAI_ENDPOINT", "DUALEAI_TRUSTED_ROOTS_FILE"])
    Reflect.deleteProperty(process.env, name);
  const received: Received[] = [];
  const outer: OuterRequest[] = [];
  const routes: {
    service: Service;
    method: string;
    path: string | RegExp;
    answer: (request: Received) => Answer | Promise<Answer>;
  }[] = [{ service: "http-bridge", method: "GET", path: HOSTS_PATH, answer: () => ({ status: 101 }) }];
  const issuer = generateKeyPairSync("x25519");
  // The SDK keeps the credential of a token for the whole process: a new platform needs a new token.
  const tokenPrefix = `dualeai_${randomBytes(8).toString("hex")}_`;
  const credentials = new Map<string, { psk: string; identity: string }>();
  const opened = new Set<string>();
  const failures: unknown[] = [];
  const toolCalls = new ToolCalls();
  let keys: Record<Service, SignedKey> = { "http-bridge": KEYS[0], libraries: KEYS[1], analytics: KEYS[1] };
  let skewMs = 0;
  let interceptor: Interceptor = () => undefined;

  const date = (): string => new Date(Date.now() - skewMs).toUTCString();

  /** The encryption reads the clock of the computer: `work` sees the one of the platform. */
  function onPlatformTime<T>(work: () => T): T {
    const clock = Date.now;
    Date.now = () => clock() - skewMs;
    try {
      return work();
    } finally {
      Date.now = clock;
    }
  }

  function exchange(request: OuterRequest): OuterAnswer {
    const { success, data: body } = platformTokenPlatformTokenIssueRequestSchema.safeParse(
      JSON.parse(Buffer.from(request.body).toString()),
    );
    if (!success) return refused(422, "VALIDATION_ERROR", "Request validation failed");
    const authorization = request.headers["authorization"] ?? "";
    let identity: string;
    let level = "aal2";
    let lifetimeMs = 8 * 3_600_000;
    if (authorization.startsWith(`Bearer ${tokenPrefix}`)) {
      identity = `service_account:${authorization.slice(`Bearer ${tokenPrefix}`.length)}`;
    } else if (authorization === `DPoP ${ACCESS_TOKEN}`) {
      if (request.headers["dpop"] !== `${request.method} ${request.url} ${NONCE}`) {
        return {
          ...refused(401, "AUTHENTICATION_FAILED", "Use the nonce"),
          headers: { "www-authenticate": 'DPoP error="use_dpop_nonce"', "dpop-nonce": NONCE },
        };
      }
      if (body.tenant_id !== TENANT) return refused(400, "BAD_REQUEST", "Name a tenant");
      identity = "user:00000000-0000-4000-8000-000000000001";
      level = "aal1";
      lifetimeMs = 600_000;
    } else {
      return refused(401, "AUTHENTICATION_FAILED", "Service token is not valid");
    }
    const client = createPublicKey({
      key: { kty: "OKP", crv: "X25519", x: Buffer.from(body.client_public_key, "hex").toString("base64url") },
      format: "jwk",
    });
    // As the SDK derives it. The credential tests settle it for both, with a value calculated outside this repository.
    const shared = diffieHellman({ privateKey: issuer.privateKey, publicKey: client });
    const psk = Buffer.from(hkdfSync("sha256", shared, "", "dualeai-platform-token/1", 32)).toString("hex");
    const id = randomBytes(64).toString("hex");
    credentials.set(id, { psk: `dualeai_${psk}`, identity });
    const issuerKey = issuer.publicKey.export({ format: "jwk" }).x ?? "";
    return {
      status: 201,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        psk_id: id,
        issuer_public_key: Buffer.from(issuerKey, "base64url").toString("hex"),
        identity,
        tenant_id: TENANT,
        assurance_level: level,
        valid_until: new Date(Date.now() - skewMs + lifetimeMs).toISOString(),
        added_by_a_later_version: true,
      }),
    };
  }

  function serverOf(service: Service): Server {
    const { privateKey, keyRecord } = keys[service];
    return new Server(privateKey, keyRecord, { maxRequestBytes: 8 * 1024 * 1024 });
  }
  /** Checks who asks, and that nobody asked the same before. Throws the refusal of the encryption. */
  function admit<Asked extends Admitted | AdmittedSocket>(
    start: RequestStart,
    authenticate: (psk: Uint8Array | undefined) => {
      readonly replayId: Uint8Array;
      admit(options: { readonly accepted: boolean }): Asked;
    },
  ): { readonly asked: Asked; readonly identity: string } {
    const credential = credentials.get(Buffer.from(start.pskId).toString("hex"));
    const authenticated = onPlatformTime(() => authenticate(credential && encoder.encode(credential.psk)));
    const id = Buffer.from(authenticated.replayId).toString("hex");
    const accepted = !opened.has(id);
    opened.add(id);
    // A request without a credential does not come this far.
    return { asked: authenticated.admit({ accepted }), identity: credential?.identity ?? "" };
  }
  /** Without the time of the caller, which the encryption adds. */
  const namedFields = (headers: readonly Header[]): Received["headers"] =>
    Object.fromEntries(headers.filter(({ name }) => name !== "date").map(({ name, value }) => [name, value]));
  async function answerTo(request: Received): Promise<Answer> {
    const { service, method, path } = request;
    const route = routes.findLast(
      (one) =>
        one.service === service &&
        one.method === method &&
        (typeof one.path === "string" ? one.path === path.split("?", 1)[0] : one.path.test(path)),
    );
    if (route !== undefined) return route.answer(request);
    // A code of its own: "NOT_FOUND" is an answer to status(), which would hide a wrong address.
    const none = problem(404, "NO_ANSWER_IN_THIS_TEST", `This test gives no answer to ${method} ${path}`);
    return { status: 404, json: none };
  }
  /** A whole answer, as the encryption takes it. */
  function wholeAnswer(answer: Extract<Answer, { status: number }>): [number, Header[], Uint8Array] {
    const fields = {
      date: date(),
      ...(answer.json === undefined ? {} : { "content-type": "application/json" }),
      ...answer.headers,
    };
    const listed = Object.entries(fields).map(([name, value]) => ({ name, value }));
    return [answer.status, listed, encoder.encode(answer.json === undefined ? "" : JSON.stringify(answer.json))];
  }

  async function protectedRequest(service: Service, envelope: Uint8Array, response: ServerResponse): Promise<void> {
    const send = (part: Uint8Array): void => {
      response.writeHead(200, { "content-type": RESPONSE_MEDIA_TYPE }).end(part);
    };
    await initialize();
    const server = serverOf(service);
    let admitted: Admitted;
    let identity: string;
    let rest: Uint8Array;
    try {
      const reader = new StartReader();
      const found = reader.feed(envelope);
      const start = found?.start ?? reader.finish();
      rest = found?.rest ?? new Uint8Array(0);
      ({ asked: admitted, identity } = admit(start, (psk) => server.authenticate(start, psk)));
    } catch (error) {
      if (!(error instanceof RefusalError)) throw error;
      if (error.reply === undefined) response.writeHead(error.status).end();
      else send(error.reply);
      return;
    } finally {
      server.close();
    }
    const { head, reader, right } = admitted;
    const { method, path, headers } = head;
    let body: Uint8Array;
    try {
      body = reader.readToEnd(rest);
    } catch (error) {
      if (!(error instanceof HpkeError)) throw error;
      send(right.protect(400));
      return;
    }
    const text = Buffer.from(body).toString();
    const request: Received = {
      service,
      method,
      path,
      headers: namedFields(headers),
      body: text === "" ? undefined : (JSON.parse(text) as unknown),
      identity,
    };
    received.push(request);
    const answer = await answerTo(request);
    if ("cut" in answer) {
      response.socket?.destroy();
    } else if ("events" in answer) {
      const { first, writer } = right.begin(200, [
        { name: "date", value: date() },
        { name: "content-type", value: "text/event-stream" },
      ]);
      const events =
        Symbol.asyncIterator in answer.events
          ? answer.events[Symbol.asyncIterator]()
          : answer.events[Symbol.iterator]();
      response.on("close", () => {
        // An iterable that waits for ever answers `return()` never.
        void events.return?.();
      });
      response.writeHead(200, { "content-type": RESPONSE_MEDIA_TYPE });
      response.write(first);
      try {
        for (let event = await events.next(); event.done !== true; event = await events.next()) {
          if (response.destroyed) return;
          response.write(writer.sealEvent(encoder.encode(event.value)));
        }
      } catch {
        response.destroy();
        return;
      }
      response.write(writer.finish());
      response.end();
    } else {
      send(right.protect(...wholeAnswer(answer)));
    }
  }

  /** Answers the first message of a WebSocket. Undefined when it does not let the host in. */
  async function letIn(socket: WebSocket, first: Uint8Array, host: string | undefined): Promise<Link | undefined> {
    await initialize();
    const server = serverOf("http-bridge");
    try {
      const start = RequestStart.fromMessage(first);
      const { asked, identity } = admit(start, (psk) => server.authenticateSocket(start, psk));
      const { authority, path } = asked.head;
      const headers = namedFields(asked.head.headers);
      const names = Object.keys(headers).toSorted().join();
      const agent = headers["user-agent"];
      if (authority !== host || names !== "sec-websocket-version,user-agent" || agent !== USER_AGENT) {
        throw new Error(`Not the opening of a host: ${authority}${path} with ${names}, by ${String(agent)}`);
      }
      const answer = await answerTo({
        service: "http-bridge",
        method: "GET",
        path,
        headers,
        body: undefined,
        identity,
      });
      if (!("status" in answer)) {
        socket.terminate();
        return undefined;
      }
      if (answer.status !== 101) {
        socket.send(asked.refuse(...wholeAnswer(answer)));
        socket.close(1000);
        return undefined;
      }
      const { first: welcome, reader, writer } = asked.accept();
      socket.send(welcome);
      return toolCalls.open(socket, reader, writer);
    } catch (error) {
      if (!(error instanceof RefusalError)) throw error;
      if (error.reply !== undefined) socket.send(error.reply);
      socket.close(error.closeCode);
      return undefined;
    } finally {
      server.close();
    }
  }
  function connect(socket: WebSocket, host: string | undefined): void {
    const fail = (error: unknown): void => {
      failures.push(error);
      socket.terminate();
    };
    // A connection that is cut, on some systems.
    socket.on("error", () => undefined);
    socket.once("message", (first: Buffer) => {
      letIn(socket, first, host)
        .then((link) => {
          if (link === undefined) return;
          socket.on("message", (data: Buffer) => {
            if (link.isOver) return;
            try {
              toolCalls.hear(link, data);
            } catch (error) {
              link.isOver = true;
              fail(error);
            }
          });
          socket.on("close", () => {
            toolCalls.leave(link);
          });
        })
        .catch(fail);
    });
  }

  const hostOf = (headers: OuterRequest["headers"]): string | undefined =>
    tls === undefined ? "platform.test" : headers["host"];
  function outerRequest(message: IncomingMessage, body: Uint8Array): OuterRequest {
    const headers = Object.fromEntries(Object.entries(message.headers).map(([name, value]) => [name, String(value)]));
    const place = tls === undefined ? "" : `/${headers["host"] ?? ""}`;
    const request: OuterRequest = {
      port: message.socket.remotePort,
      url: `https:/${place}${message.url ?? "/"}`,
      method: message.method ?? "GET",
      headers,
      body,
    };
    outer.push(request);
    return request;
  }
  function send(response: ServerResponse, answer: OuterAnswer): void {
    if ("cut" in answer) response.socket?.destroy();
    else if ("frames" in answer) throw new Error("Only a WebSocket has frames");
    else response.writeHead(answer.status, answer.headers).end(answer.body);
  }

  async function upgrade(message: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const request = outerRequest(message, new Uint8Array());
    const answer = await interceptor(request);
    if (answer === undefined) {
      if (!request.url.endsWith("/http-bridge/v1/hpke")) throw new Error(`No WebSocket opens at ${request.url}`);
      sockets.handleUpgrade(message, socket, head, (open) => {
        connect(open, hostOf(request.headers));
      });
    } else if ("frames" in answer) {
      (answer.isForeign ? foreignSockets : sockets).handleUpgrade(message, socket, head, (open) => {
        for (const frame of answer.frames) open.send(Buffer.from(frame));
        if (answer.closes === true) open.close();
        else if (answer.closes !== false) open.close(answer.closes);
      });
    } else {
      if (!("cut" in answer)) {
        const headers = { ...answer.headers, connection: "close", "content-length": "0" };
        const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
        socket.write(`HTTP/1.1 ${answer.status} Refused\r\n${lines.join("")}\r\n`);
      }
      socket.destroy();
    }
  }

  async function serve(message: IncomingMessage, response: ServerResponse): Promise<void> {
    const request = outerRequest(message, await readAll(message));
    const { url } = request;
    // Anybody on the way can write this one: the SDK must read only the time inside the encryption.
    response.setHeader("date", "Mon, 01 Jan 2001 00:00:00 GMT");
    const replaced = await interceptor(request);
    if (replaced !== undefined) {
      send(response, replaced);
      return;
    }
    const { hostname, pathname } = new URL(url);
    const service = SERVICES.find((one) => pathname === `/${one}/v1/hpke`);
    if (hostname === "storage.test" && request.method === "PUT") {
      send(response, { status: 200, headers: { etag: `"${createHash("md5").update(request.body).digest("hex")}"` } });
    } else if (pathname === "/profile/v1/raw/platform-token" && request.method === "POST") {
      send(response, exchange(request));
    } else if (service !== undefined && request.method === "GET") {
      const body = recordOf(keys[service].keyRecord);
      send(response, { status: 200, headers: { "content-type": "application/octet-stream" }, body });
    } else if (service !== undefined && request.headers["content-type"] === REQUEST_MEDIA_TYPE) {
      await protectedRequest(service, request.body, response);
    } else {
      send(response, { status: 404 });
    }
  }

  const answer = (message: IncomingMessage, response: ServerResponse): void => {
    serve(message, response).catch((error: unknown) => {
      if (message.destroyed && !message.complete) return; // the client left during its upload
      failures.push(error);
      response.destroy();
    });
  };
  const server = tls === undefined ? createServer(answer) : createTlsServer(tls, answer);
  const settings = { noServer: true, perMessageDeflate: false, maxPayload: MAX_CLIENT_MESSAGE };
  // It takes what the SDK speaks, the only thing that it asks for.
  const sockets = new WebSocketServer(settings);
  const foreignSockets = new WebSocketServer({ ...settings, handleProtocols: () => false });
  server.on("upgrade", (message: IncomingMessage, socket: Duplex, head: Buffer) => {
    upgrade(message, socket, head).catch((error: unknown) => {
      failures.push(error);
      socket.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  // No test asks an address outside this computer.
  globalThis.fetch = (input, init) => {
    const { origin, hostname, pathname, search } = new URL(input instanceof Request ? input.url : input);
    if (hostname === "127.0.0.1") return realFetch(input, init);
    if (origin !== "https://platform.test" && origin !== "https://storage.test") {
      return Promise.reject(new Error(`A test asked ${origin}`));
    }
    return realFetch(`http://127.0.0.1:${port}/${hostname}${pathname}${search}`, init);
  };

  globalThis.WebSocket = class extends RealSocket {
    constructor(address: string | URL, options?: string | string[]) {
      const { origin, hostname, pathname } = new URL(address);
      if (origin !== "wss://platform.test") throw new Error(`A test opened ${origin}`);
      super(`ws://127.0.0.1:${port}/${hostname}${pathname}`, options);
    }
  };

  return {
    endpoint: tls === undefined ? "https://platform.test" : `https://127.0.0.1:${port}`,
    trustedRootsFile: fileURLToPath(ROOT),
    address: `http://127.0.0.1:${port}`,
    token: `${tokenPrefix}stock-desk`,
    tokenOf: (serviceAccountId) => tokenPrefix + serviceAccountId,
    toolCalls,
    received,
    outer,
    on(service, method, path, answer) {
      routes.push({ service, method, path, answer });
    },
    intercept(answer) {
      interceptor = answer;
    },
    revoke() {
      credentials.clear();
    },
    rotateKey() {
      const { "http-bridge": bridge, libraries } = keys;
      keys = { "http-bridge": libraries, libraries: bridge, analytics: bridge };
    },
    clockSkew(ms) {
      skewMs = ms;
    },
    async stop() {
      Object.assign(globalThis, { fetch: realFetch, WebSocket: RealSocket });
      toolCalls.cut();
      // Node keeps one that it refuses open.
      for (const { clients } of [sockets, foreignSockets]) for (const socket of clients) socket.terminate();
      const closed = new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      server.closeAllConnections();
      await closed;
      if (failures.length > 0) throw failures[0];
    },
  };
}
