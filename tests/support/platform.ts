// A platform on this computer: it issues credentials and opens each encrypted request as Duale AI does.
import { createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import {
  type Admitted,
  HpkeError,
  initialize,
  REQUEST_MEDIA_TYPE,
  RefusalError,
  RESPONSE_MEDIA_TYPE,
  Server,
  StartReader,
} from "@dualeai/hpke-http/node";
import type { Service } from "../../dist/events/transport.js";
import { platformTokenPlatformTokenIssueRequestSchema } from "../../dist/models/platform-token.zod.js";
import { KEYS, type SignedKey } from "./keys.ts";
import { problem } from "./shared.ts";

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
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}
export type OuterAnswer =
  | { readonly status: number; readonly headers?: Record<string, string>; readonly body?: string | Uint8Array }
  /** The connection is lost after the request arrived. */
  | { readonly cut: true };

type Interceptor = (request: OuterRequest) => OuterAnswer | undefined | Promise<OuterAnswer | undefined>;

export interface Platform {
  readonly endpoint: "https://platform.test";
  /** The file of the root that signed the key of each service. Without it, the SDK trusts only Duale AI's own roots. */
  readonly trustedRootsFile: string;
  /** Where it listens: it reads `<address>/<host>/<path>` as `https://<host>/<path>`. A browser asks there. */
  readonly address: string;
  /** A token of the service account supplied with the Agent `stock-desk`. No other platform accepts it. */
  readonly token: string;
  /** A token of any other service account of the same Tenant. */
  tokenOf(serviceAccountId: string): string;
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
/** What a test gives as `accessToken` for a person. The proof that goes with it is `<method> <url> <nonce>`. */
export const ACCESS_TOKEN = "person-access-token";
const SERVICES: readonly Service[] = ["http-bridge", "libraries", "analytics"];
const encoder = new TextEncoder();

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

export async function startPlatform(): Promise<Platform> {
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
  }[] = [];
  const issuer = generateKeyPairSync("x25519");
  // The SDK keeps the credential of a token for the whole process: a new platform needs a new token.
  const tokenPrefix = `dualeai_${randomBytes(8).toString("hex")}_`;
  const credentials = new Map<string, { psk: string; identity: string }>();
  const opened = new Set<string>();
  const failures: unknown[] = [];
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

  async function protectedRequest(service: Service, envelope: Uint8Array, response: ServerResponse): Promise<void> {
    const send = (part: Uint8Array): void => {
      response.writeHead(200, { "content-type": RESPONSE_MEDIA_TYPE }).end(part);
    };
    await initialize();
    const { privateKey, keyRecord } = keys[service];
    const server = new Server(privateKey, keyRecord, { maxRequestBytes: 8 * 1024 * 1024 });
    let admitted: Admitted;
    let identity: string;
    let rest: Uint8Array;
    try {
      const reader = new StartReader();
      const found = reader.feed(envelope);
      const start = found?.start ?? reader.finish();
      rest = found?.rest ?? new Uint8Array(0);
      const credential = credentials.get(Buffer.from(start.pskId).toString("hex"));
      const psk = credential && encoder.encode(credential.psk);
      const authenticated = onPlatformTime(() => server.authenticate(start, psk));
      // A request without a credential does not come this far.
      identity = credential?.identity ?? "";
      const id = Buffer.from(authenticated.replayId).toString("hex");
      const accepted = !opened.has(id);
      opened.add(id);
      admitted = authenticated.admit({ accepted });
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
      headers: Object.fromEntries(
        headers.filter(({ name }) => name !== "date").map(({ name, value }) => [name, value]),
      ),
      body: text === "" ? undefined : (JSON.parse(text) as unknown),
      identity,
    };
    received.push(request);
    const route = routes.findLast(
      (one) =>
        one.service === service &&
        one.method === method &&
        (typeof one.path === "string" ? one.path === path.split("?", 1)[0] : one.path.test(path)),
    );
    // A code of its own: "NOT_FOUND" is an answer to status(), which would hide a wrong address.
    const none = problem(404, "NO_ANSWER_IN_THIS_TEST", `This test gives no answer to ${method} ${path}`);
    const answer: Answer = route === undefined ? { status: 404, json: none } : await route.answer(request);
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
      const fields = {
        date: date(),
        ...(answer.json === undefined ? {} : { "content-type": "application/json" }),
        ...answer.headers,
      };
      const listed = Object.entries(fields).map(([name, value]) => ({ name, value }));
      const content = encoder.encode(answer.json === undefined ? "" : JSON.stringify(answer.json));
      send(right.protect(answer.status, listed, content));
    }
  }

  async function serve(message: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = `https:/${message.url ?? "/"}`;
    const request: OuterRequest = {
      url,
      method: message.method ?? "GET",
      headers: Object.fromEntries(Object.entries(message.headers).map(([name, value]) => [name, String(value)])),
      body: await readAll(message),
    };
    outer.push(request);
    // Anybody on the way can write this one: the SDK must read only the time inside the encryption.
    response.setHeader("date", "Mon, 01 Jan 2001 00:00:00 GMT");
    const send = (answer: OuterAnswer): void => {
      if ("cut" in answer) response.socket?.destroy();
      else response.writeHead(answer.status, answer.headers).end(answer.body);
    };
    const replaced = await interceptor(request);
    if (replaced !== undefined) {
      send(replaced);
      return;
    }
    const { hostname, pathname } = new URL(url);
    const service = SERVICES.find((one) => pathname === `/${one}/v1/hpke`);
    if (hostname === "storage.test" && request.method === "PUT") {
      send({ status: 200, headers: { etag: `"${createHash("md5").update(request.body).digest("hex")}"` } });
    } else if (pathname === "/profile/v1/raw/platform-token" && request.method === "POST") {
      send(exchange(request));
    } else if (service !== undefined && request.method === "GET") {
      const body = recordOf(keys[service].keyRecord);
      send({ status: 200, headers: { "content-type": "application/octet-stream" }, body });
    } else if (service !== undefined && request.headers["content-type"] === REQUEST_MEDIA_TYPE) {
      await protectedRequest(service, request.body, response);
    } else {
      send({ status: 404 });
    }
  }

  const server = createServer((message, response) => {
    serve(message, response).catch((error: unknown) => {
      if (message.destroyed && !message.complete) return; // the client left during its upload
      failures.push(error);
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  const realFetch = globalThis.fetch;
  // No test asks an address outside this computer.
  globalThis.fetch = (input, init) => {
    const { origin, hostname, pathname, search } = new URL(input instanceof Request ? input.url : input);
    if (hostname === "127.0.0.1") return realFetch(input, init);
    if (origin !== "https://platform.test" && origin !== "https://storage.test") {
      return Promise.reject(new Error(`A test asked ${origin}`));
    }
    return realFetch(`http://127.0.0.1:${port}/${hostname}${pathname}${search}`, init);
  };

  return {
    endpoint: "https://platform.test",
    trustedRootsFile: fileURLToPath(ROOT),
    address: `http://127.0.0.1:${port}`,
    token: `${tokenPrefix}stock-desk`,
    tokenOf: (serviceAccountId) => tokenPrefix + serviceAccountId,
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
      globalThis.fetch = realFetch;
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
