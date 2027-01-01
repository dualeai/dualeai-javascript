// Hosts of Tools in their own processes, on this runtime, and what stands between them and the platform.
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { HostTiming } from "../../dist/context.js";
import { type Platform, startPlatform } from "./platform.ts";

export const isBun = process.versions["bun"] !== undefined;

export interface HostSettings {
  readonly waits: Partial<HostTiming>;
  /**
   * `later`: serves once a Task of its own has ended. `exit`: serves, then ends the process itself. `asks`: two Tasks
   * at once. `send`: one Task, whose result it does not read. `tokens`: a server with a token for each customer.
   */
  readonly work: "serve" | "later" | "exit" | "ask" | "asks" | "send" | "tokens";
  /** More Tools, which take about 230 KiB. */
  readonly hasLargeTools?: true;
}
export interface HostProcess {
  /** All that it wrote so far. */
  readonly lines: readonly string[];
  /** Gives the exit code, or the signal that ended it. */
  readonly ended: Promise<number | NodeJS.Signals | null>;
  kill(signal: NodeJS.Signals): void;
}

/** A platform with a real address. */
export class Site {
  readonly platform: Platform;
  readonly #folder: string;
  readonly #children: { kill(signal: NodeJS.Signals): void }[] = [];
  readonly #servers: Server[] = [];
  readonly #sockets = new Set<Socket>();

  static async start(): Promise<Site> {
    // Made for this run alone: no key is ever stored.
    const folder = await mkdtemp(join(tmpdir(), "dualeai-"));
    const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
    const kind = ["-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1"];
    const names = ["-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"];
    execFileSync("openssl", ["req", ...kind, ...names, "-keyout", key, "-out", cert], { stdio: "ignore" });
    const tls = { key: await readFile(key, "utf8"), cert: await readFile(cert, "utf8") };
    return new Site(await startPlatform(tls), folder);
  }
  private constructor(platform: Platform, folder: string) {
    this.platform = platform;
    this.#folder = folder;
  }

  /** `flags`: those of the runtime. */
  run(settings: HostSettings, env: Record<string, string> = {}, flags: readonly string[] = []): HostProcess {
    const file = fileURLToPath(
      new URL(`../processes/${settings.work === "tokens" ? "tokens" : "host"}.ts`, import.meta.url),
    );
    const child = spawn(process.execPath, [...flags, file], {
      env: {
        PATH: process.env["PATH"],
        NODE_EXTRA_CA_CERTS: join(this.#folder, "cert.pem"),
        DUALEAI_TOKEN: this.platform.token,
        DUALEAI_ENDPOINT: this.platform.endpoint,
        DUALEAI_TRUSTED_ROOTS_FILE: this.platform.trustedRootsFile,
        HOST_SETTINGS: JSON.stringify(settings),
        HOST_FOLDER: this.#folder,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
      // One that never ends by itself fails its test, which would wait for ever.
      timeout: 30_000,
      killSignal: "SIGKILL",
    });
    this.#children.push(child);
    const lines: string[] = [];
    for (const input of [child.stdout, child.stderr]) {
      createInterface({ input }).on("line", (line) => lines.push(line));
    }
    const ended = new Promise<number | NodeJS.Signals | null>((resolve) => {
      child.on("close", (code, signal) => {
        resolve(code ?? signal);
      });
    });
    return { lines, ended, kill: (signal) => child.kill(signal) };
  }

  /** Ends the "compute" of this amount, which holds the thread of its host until then. */
  release(amount: number): void {
    writeFileSync(join(this.#folder, String(amount)), "");
  }

  /** The address of a line to the platform that carries this many bytes in a second towards it. */
  async slowLine(bytesPerSecond: number): Promise<string> {
    const { port } = new URL(this.platform.endpoint);
    const server = createServer((near) => {
      const far = connect(Number(port), "127.0.0.1");
      this.#keep(near, far);
      far.pipe(near);
      const carry = async (): Promise<void> => {
        // By the clock: the timers of a busy machine come late, and would make the line slower and slower.
        let isFreeAt = 0;
        for await (const bytes of near as AsyncIterable<Buffer>) {
          isFreeAt = Math.max(isFreeAt, performance.now());
          // By little: what is short and behind something long comes soon after it, as on a real line.
          for (let at = 0; at < bytes.byteLength; at += 8_192) {
            const some = bytes.subarray(at, at + 8_192);
            isFreeAt += (some.byteLength / bytesPerSecond) * 1_000;
            await delay(Math.max(0, isFreeAt - performance.now()));
            far.write(some);
          }
        }
      };
      // The test ends the line whenever it is over.
      carry().catch(() => undefined);
    });
    return `https://127.0.0.1:${await this.#listen(server)}`;
  }

  /** A proxy of a company, which leads to the platform. `asked` has each address that somebody asked it for. */
  async proxy(credentials: string): Promise<{ port: number; asked: string[] }> {
    const asked: string[] = [];
    const expected = `Basic ${Buffer.from(credentials).toString("base64")}`;
    const server = createHttpServer().on("connect", ({ url = "", headers }, near: Socket, head: Buffer) => {
      this.#keep(near);
      if (headers["proxy-authorization"] !== expected) {
        near.end(
          "HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\nContent-Length: 0\r\n\r\n",
        );
        return;
      }
      asked.push(url);
      const far = connect(Number(new URL(this.platform.endpoint).port), "127.0.0.1", () => {
        near.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        far.write(head);
        far.pipe(near);
        near.pipe(far);
      });
      this.#keep(far);
    });
    return { port: await this.#listen(server), asked };
  }
  async #listen(server: Server): Promise<number> {
    this.#servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as AddressInfo).port;
  }
  #keep(...sockets: Socket[]): void {
    for (const socket of sockets) {
      this.#sockets.add(socket);
      // One side that leaves is no fault of the test.
      socket.on("error", () => undefined);
      socket.on("close", () => {
        for (const other of sockets) other.destroy();
      });
    }
  }

  async stop(): Promise<void> {
    for (const child of this.#children) child.kill("SIGKILL");
    for (const socket of this.#sockets) socket.destroy();
    for (const server of this.#servers) await new Promise((resolve) => server.close(resolve));
    await rm(this.#folder, { recursive: true });
    await this.platform.stop();
  }
}
