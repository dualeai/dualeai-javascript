import { ConfigurationError } from "./exceptions.js";
import { agentIdSchema } from "./models/agent-id.zod.js";
import { tenantIdSchema } from "./models/tenant-id.zod.js";
import { personCredentials, serviceCredentials } from "./platform-token.js";
import type { CredentialProvider } from "./platform-token.js";
import { checkOptions } from "./result-schema.js";
import { isPage, readEnv } from "./runtime.js";
import { isPlain } from "./tools/serialization.js";
import type { Logger, SDKOptions, SignIn, SignInOptions } from "./types.js";
import { isObject } from "./wire.js";

const DEFAULT_ENDPOINT = "https://api.beta.duale.ai";

export interface Config {
  /** Reads the environment, unless the option gave it. */
  endpoint(): string;
  readonly log: Logger;
  readonly credentials: CredentialProvider;
  /** The Agent that does the Tasks. Undefined for the ID of the token's service account. */
  agentId(): string | undefined;
}

/** Throws at once for a wrong option. What comes from the environment is read, and refused, at the first call. */
export function resolveConfig(options: SDKOptions | SignInOptions | undefined): Config {
  // Without the inherited options: another package that changes `Object.prototype` never chooses where the token goes.
  const own: Record<string, unknown> = { __proto__: null, ...options };
  const isPerson = "signIn" in own;
  const names = [...(isPerson ? ["signIn", "tenantId"] : ["token"]), "agentId", "endpoint", "logger"];
  checkOptions("createSdk()", options, names);
  if (options !== undefined && !isPlain(options)) {
    // The token of a class getter would be dropped in silence, and the one of the environment would act instead.
    throw new TypeError(`createSdk() takes its options in a plain object: { ${names.join(", ")} }.`);
  }

  const endpoint = endpointOf(own["endpoint"]);
  const log = loggerOf(own["logger"]);
  if (isPerson) {
    const person = personOf(own);
    return { endpoint, log, credentials: personCredentials(endpoint, person, log), agentId: () => person.agentId };
  }
  return { endpoint, log, credentials: serviceCredentials(endpoint, tokenOf(own), log), agentId: agentOf(own) };
}

function endpointOf(option: unknown): () => string {
  if (option === undefined) {
    return () => checkEndpoint(readEnv("DUALEAI_ENDPOINT") ?? DEFAULT_ENDPOINT, "DUALEAI_ENDPOINT");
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
  if (hasFunctions<Logger>(option, ["debug", "info", "warn", "error"])) return option;
  throw new TypeError('"logger" takes an object with the functions debug, info, warn and error, such as console.');
}
function hasFunctions<T extends object>(value: unknown, names: (keyof T)[]): value is T {
  return isObject(value) && names.every((name) => typeof Reflect.get(value, name) === "function");
}

/** What the SDK has to say when the developer gave no logger. */
export const consoleLogger: Logger = {
  // Only a logger of the developer asks for this much.
  debug: () => undefined,
  info: () => undefined,
  warn(...line) {
    // eslint-disable-next-line no-console -- this is the default logger.
    console.warn(...line);
  },
  error(...line) {
    // eslint-disable-next-line no-console -- this is the default logger.
    console.error(...line);
  },
};

function wrong(message: string): ConfigurationError {
  return new ConfigurationError(message, {});
}
