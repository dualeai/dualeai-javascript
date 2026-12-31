import { resolveConfig } from "./config.js";
import { TIMING } from "./context.js";
import type { Context, Timing } from "./context.js";
import { httpTransport } from "./events/http-transport.js";
import { ConfigurationError, DualeAIConnectionError } from "./exceptions.js";
import { librariesClient } from "./libraries.js";
import { agentResponse, checkedTaskId, handOver } from "./response.js";
import type { HandOverOptions, Shared } from "./response.js";
import { checkOptions, resultReader } from "./result-schema.js";
import { toolHost } from "./tools/host.js";
import type { DualeAISDK, SDKOptions, SignInOptions } from "./types.js";

/** The SDK over any transport: the real one, or the one of `dualeai/testing`. `closed` ends every call that still waits. */
export function buildSdk(parts: Omit<Context, "closed">, closed: AbortController): DualeAISDK {
  const context: Context = { ...parts, closed: closed.signal };
  const tools = toolHost(context);
  const shared: Shared = { context, tools };
  const close = async (): Promise<void> => {
    await tools.close();
    closed.abort(new DualeAIConnectionError("The SDK was closed before this call ended. close() stops no Task.", {}));
    parts.transport.close();
  };
  return {
    // Here and below, the type follows the option `result`, which `resultReader()` checks.
    ask: ((objective: string, options?: HandOverOptions) =>
      handOver(shared, null, objective, options)) as DualeAISDK["ask"],
    openTask: ((taskId: string, options?: { result?: unknown }) => {
      checkOptions("openTask()", options, ["result"]);
      return agentResponse(shared, checkedTaskId("openTask()", taskId), resultReader(options?.result));
    }) as DualeAISDK["openTask"],
    tool: tools.tool,
    libraries: librariesClient(context),
    close,
    [Symbol.asyncDispose]: close,
  };
}

// This form comes first: in the other order, the compiler gives no type to the parameters of a `createProof` written in
// the call.
/**
 * For a person who is signed in, in place of a service token. See {@link SignInOptions}.
 *
 * @experimental For Duale AI's own applications. It can change in any version.
 */
export function createSdk(options: SignInOptions): DualeAISDK;
/** Opens nothing: the first call reads the environment and connects. A wrong option throws here. */
export function createSdk(options?: SDKOptions): DualeAISDK;
export function createSdk(options?: SDKOptions | SignInOptions): DualeAISDK {
  return connectedSdk(options, TIMING);
}

/** `createSdk()` with the waits of `timing`. The package does not export it. */
export function connectedSdk(options: SDKOptions | SignInOptions | undefined, timing: Timing): DualeAISDK {
  const config = resolveConfig(options);
  const sdk = buildSdk({ transport: httpTransport(config), timing, log: config.log }, new AbortController());
  return options !== undefined && "signIn" in options ? { ...sdk, tool: refuseTool } : sdk;
}

function refuseTool(): never {
  // A person's page would replace the Tools that the customer's server offers to the same Agent.
  throw new ConfigurationError("tool() needs a service token: an SDK that signs a person in offers no Tool.", {});
}
