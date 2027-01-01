import type { Trust } from "./events/http-transport.js";
import { ConfigurationError } from "./exceptions.js";
import { agentIdSchema } from "./models/agent-id.zod.js";
import { tenantIdSchema } from "./models/tenant-id.zod.js";
import { EXCHANGE_MS, personCredentials, serviceCredentials } from "./platform-token.js";
import type { CredentialProvider } from "./platform-token.js";
import { checkOptions } from "./result-schema.js";
import { isPage, readEnv } from "./runtime.js";
import { isPlain } from "./tools/serialization.js";
import { fileRoots, shippedRoots } from "./trusted-roots.js";
import type { RootsFile, TrustedRoots } from "./trusted-roots.js";
import type { Logger, SDKOptions, SignIn, SignInOptions } from "./types.js";
import { isObject } from "./wire.js";

const DEFAULT_ENDPOINT = "https://api.beta.duale.ai";

export interface Config {
  /**
   * Reads the environment, unless the options gave both. The roots are read at the first call, which starts the
   * encryption, and kept once accepted.
   */
  trust(): Promise<Trust>;
  readonly log: Logger;
  readonly credentials: CredentialProvider;
  /** The Agent that does the Tasks. Undefined for the ID of the token's service account. */
  agentId(): string | undefined;
  /** What hosts the Tools. Null for a person, who hosts none. */
  readonly hosting: { token(): string; readonly maxConcurrentTools: number } | null;
}

/** Throws at once for a wrong option. What comes from the environment is read, and refused, at the first call. */
export function resolveConfig(options: SDKOptions | SignInOptions | undefined): Config {
  // Without the inherited options: another package that changes `Object.prototype` never chooses where the token goes.
  const own: Record<string, unknown> = { __proto__: null, ...options };
  const isPerson = "signIn" in own;
  const names = [
    ...(isPerson ? ["signIn", "tenantId"] : ["token", "maxConcurrentTools"]),
    ...["agentId", "endpoint", "trustedRootsFile", "logger"],
  ];
  checkOptions("createSdk()", options, names);
  if (options !== undefined && !isPlain(options)) {
    // The token of a class getter would be dropped in silence, and the one of the environment would act instead.
    throw new TypeError(`createSdk() takes its options in a plain object: { ${names.join(", ")} }.`);
  }

  const rootsFile = rootsFileOf(own["trustedRootsFile"]);
  const endpoint = endpointOf(own["endpoint"], rootsFile);
  const log = loggerOf(own["logger"]);
  const roots = rootsOf(rootsFile, log);
  const trust = async (): Promise<Trust> => ({ endpoint: endpoint(), roots: await roots() });
  if (isPerson) {
    const person = personOf(own);
    const credentials = personCredentials(endpoint, person, log);
    return { trust, log, credentials, agentId: () => person.agentId, hosting: null };
  }
  const token = tokenOf(own);
  return {
    trust,
    log,
    credentials: serviceCredentials(endpoint, token, log, EXCHANGE_MS),
    agentId: agentOf(own),
    hosting: { token, maxConcurrentTools: slotsOf(own["maxConcurrentTools"]) },
  };
}

function endpointOf(option: unknown, rootsFile: () => RootsFile | null): () => string {
  if (option === undefined) {
    return () => {
      const address = readEnv("DUALEAI_ENDPOINT");
      if (address !== undefined) return checkEndpoint(address, "DUALEAI_ENDPOINT");
      // The roots of a file are those of another installation: the token must not go to Duale AI's own address.
      const file = rootsFile();
      if (file === null) return DEFAULT_ENDPOINT;
      throw wrong(
        `${file.setting} is set, so set "endpoint" or DUALEAI_ENDPOINT too, to the address of the same installation of Duale AI.`,
      );
    };
  }
  const address = checkEndpoint(option, '"endpoint"');
  return () => address;
}
function checkEndpoint(value: unknown, name: string): string {
  if (typeof value === "string" && URL.canParse(value)) {
    const { protocol, origin, href } = new URL(value);
    if (protocol === "https:" && href === `${origin}/`) return origin;
  }
  // The value can hold a password, so the message does not quote it.
  throw wrong(`${name} takes an https address and nothing after it, such as "${DEFAULT_ENDPOINT}".`);
}

function rootsFileOf(option: unknown): () => RootsFile | null {
  if (option !== undefined) {
    const file = { setting: '"trustedRootsFile"', path: checkPath(option, '"trustedRootsFile"') };
    return () => file;
  }
  return () => {
    const path = readEnv("DUALEAI_TRUSTED_ROOTS_FILE");
    if (path === undefined) return null;
    return { setting: "DUALEAI_TRUSTED_ROOTS_FILE", path: checkPath(path, "DUALEAI_TRUSTED_ROOTS_FILE") };
  };
}
/** The form of a service token, which no name of a root file has: it holds neither a dot nor a folder. */
const SERVICE_TOKEN = /^dualeai_[A-Za-z0-9_-]+$/;

/** The errors that name the file print its path, so neither the text of a key nor a token passes as one. */
function checkPath(value: unknown, name: string): string {
  if (typeof value === "string" && SERVICE_TOKEN.test(value)) {
    throw wrong(
      `${name} holds a service token, not the path of a file. Give the path of the root public key file of an installation of Duale AI.`,
    );
  }
  if (typeof value === "string" && value !== "" && !/-----|[\r\n]/.test(value)) return value;
  throw wrong(`${name} takes the path of the root public key file of an installation of Duale AI, not its text.`);
}
function rootsOf(rootsFile: () => RootsFile | null, log: Logger): () => Promise<TrustedRoots> {
  let roots: Promise<TrustedRoots> | undefined;
  async function read(): Promise<TrustedRoots> {
    const file = rootsFile();
    const trusted = await (file === null ? shippedRoots() : fileRoots(file));
    log.debug("The SDK uses only the keys that these roots signed", {
      trustedRoots: trusted.fingerprints,
      file: trusted.file?.path ?? null,
    });
    return trusted;
  }
  return () => {
    // A file that is repaired is read again at the next call.
    roots ??= read().catch((error: unknown) => {
      roots = undefined;
      throw error;
    });
    return roots;
  };
}

function tokenOf(own: Record<string, unknown>): () => string {
  const option = own["token"];
  // An empty text is how a missing setting often arrives.
  if (option !== undefined && option !== "") {
    refusePage();
    const token = checkToken(option, '"token"');
    return () => token;
  }
  return () => {
    refusePage();
    if ("token" in own) {
      throw wrong(
        'The option "token" has no value. The SDK does not take DUALEAI_TOKEN in its place, since the calls would then come from another service account. Leave the option out to use DUALEAI_TOKEN.',
      );
    }
    const token = readEnv("DUALEAI_TOKEN");
    if (token !== undefined) return checkToken(token, "DUALEAI_TOKEN");
    throw wrong(
      'No service token. Set DUALEAI_TOKEN, or call createSdk({ token }). An administrator creates the token in the Platform, on the page of your Agent or of your service account. To test without a token, use createMockSdk() from "dualeai/testing".',
    );
  };
}
/** No character that a header refuses: its error would quote the token. */
function checkToken(value: unknown, name: string): string {
  if (typeof value === "string" && /^dualeai_[\x21-\x7e]+$/.test(value)) return value;
  throw wrong(
    `${name} is not a service token, which starts with "dualeai_" and has no space or line end. Copy it again.`,
  );
}
function refusePage(): void {
  if (!isPage()) return;
  throw wrong(
    "A service token cannot be used in a web page, where every visitor can read it. Call the SDK from your server, and revoke this token if a page already had it.",
  );
}

function agentOf(own: Record<string, unknown>): () => string | undefined {
  const option = own["agentId"];
  if (option !== undefined && option !== "") {
    const agentId = checkAgentId(option, '"agentId"');
    return () => agentId;
  }
  return () => {
    if ("agentId" in own) {
      throw wrong(
        'The option "agentId" has no value. The SDK does not take DUALEAI_AGENT_ID in its place, since the Tasks would then go to another Agent. Leave the option out to use DUALEAI_AGENT_ID.',
      );
    }
    const agentId = readEnv("DUALEAI_AGENT_ID");
    return agentId === undefined ? undefined : checkAgentId(agentId, "DUALEAI_AGENT_ID");
  };
}
/** It is one step of an address: another text, such as "..", would name something else there. */
function checkAgentId(value: unknown, name: string): string {
  const { success, data } = agentIdSchema.safeParse(value);
  if (success) return data;
  // The value can be a token in the wrong place, so the message does not quote it.
  throw wrong(
    `${name} is not the ID of an Agent, such as "invoice-review". Copy it from the page of the Agent, in the Platform.`,
  );
}

function slotsOf(option: unknown): number {
  if (option === undefined) return 100;
  if (typeof option === "number" && Number.isSafeInteger(option) && option >= 1) return option;
  throw new TypeError('"maxConcurrentTools" takes a whole number from 1.');
}

function personOf(own: Record<string, unknown>): SignInOptions {
  const { signIn } = own;
  if (!hasFunctions<SignIn>(signIn, ["getCredential"])) {
    throw new TypeError('"signIn" takes an object with the function getCredential().');
  }
  // Each is one step of an address: another text, such as "..", would name something else there.
  const tenantId = tenantIdSchema.safeParse(own["tenantId"]).data;
  const agentId = agentIdSchema.safeParse(own["agentId"]).data;
  if (tenantId === undefined || agentId === undefined) {
    throw new TypeError('"signIn" needs "tenantId" and "agentId", the IDs of the Agent that the person asks.');
  }
  return { signIn, tenantId, agentId };
}

function loggerOf(option: unknown): Logger {
  if (option === undefined) return consoleLogger;
  if (hasFunctions<Logger>(option, ["debug", "info", "warn", "error"])) return carefulLogger(option);
  throw new TypeError('"logger" takes an object with the functions debug, info, warn and error, such as console.');
}
function hasFunctions<T extends object>(value: unknown, names: (keyof T)[]): value is T {
  return isObject(value) && names.every((name) => typeof Reflect.get(value, name) === "function");
}

/** One for each logger: two SDKs that share it write one line for what they share. */
const carefulLoggers = new WeakMap<Logger, Logger>();
/** A logger that throws ends neither a Tool Call nor the process. */
function carefulLogger(own: Logger): Logger {
  const known = carefulLoggers.get(own);
  if (known !== undefined) return known;
  const failureOf = (write: () => void): { readonly error: unknown } | undefined => {
    try {
      write();
      return undefined;
    } catch (error) {
      return { error };
    }
  };
  const write =
    (level: keyof Logger) =>
    (...line: Parameters<Logger["info"]>): void => {
      const [message, details] = line;
      const refusal = failureOf(() => {
        own[level](...line);
      });
      if (refusal === undefined) return;
      const failure =
        details === undefined
          ? refusal
          : // Such as a logger that writes JSON, for an error that holds itself.
            failureOf(() => {
              own[level](`${message} The logger refused its error.`, refusal);
            });
      if (failure !== undefined) consoleLogger.error(`The logger failed on this line: ${message}`, failure);
    };
  const careful = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
  carefulLoggers.set(own, careful);
  return careful;
}

/** What the SDK has to say when the developer gave no logger. */
class ConsoleLogger implements Logger {
  #hosts = 0;

  /** Until the returned function is called, also says what each Tool Call did, for whoever runs a host. */
  showInfo(): () => void {
    this.#hosts += 1;
    return () => {
      this.#hosts -= 1;
    };
  }
  debug(): void {
    // Only a logger of the developer asks for this much.
  }
  info(...line: Parameters<Logger["info"]>): void {
    // eslint-disable-next-line no-console -- this is the default logger.
    if (this.#hosts > 0) console.info(...line);
  }
  warn(...line: Parameters<Logger["warn"]>): void {
    // eslint-disable-next-line no-console -- this is the default logger.
    console.warn(...line);
  }
  error(...line: Parameters<Logger["error"]>): void {
    // eslint-disable-next-line no-console -- this is the default logger.
    console.error(...line);
  }
}
/** One for the process, which writes to one console. */
export const consoleLogger = new ConsoleLogger();

function wrong(message: string): ConfigurationError {
  return new ConfigurationError(message, {});
}
