import { resolveConfig } from "./config.js";
import { closedError, Context, TIMING } from "./context.js";
import type { Timing } from "./context.js";
import { httpTransport } from "./events/http-transport.js";
import { librariesClient } from "./libraries.js";
import { agentResponse, checkedTaskId, handOver } from "./response.js";
import type { HandOverOptions, Shared } from "./response.js";
import { checkOptions, resultReader } from "./result-schema.js";
import { noToolHost, toolHost } from "./tools/host.js";
import type { ToolHost } from "./tools/host.js";
import { findHost } from "./tools/start.js";
import type { FindHost } from "./tools/start.js";
import type { DualeAISDK, SDKOptions, SignInOptions } from "./types.js";

/** The SDK over any transport and any host: the real ones, or those of `dualeai/testing`. */
export function buildSdk(context: Context, tools: ToolHost): DualeAISDK {
  const shared: Shared = { context, tools };
  const close = async (): Promise<void> => {
    await tools.close();
    context.close(closedError());
    context.transport.close();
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
    serveTools: tools.serveTools,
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

/** `createSdk()` with other waits, or another host. The package does not export it. */
export function connectedSdk(
  options: SDKOptions | SignInOptions | undefined,
  timing: Timing,
  find: FindHost = findHost,
): DualeAISDK {
  const config = resolveConfig(options);
  const context = new Context({ transport: httpTransport(config), timing, log: config.log });
  const tools =
    config.hosting === null ? noToolHost() : toolHost(context, { ...config, ...config.hosting, findHost: find });
  return buildSdk(context, tools);
}
