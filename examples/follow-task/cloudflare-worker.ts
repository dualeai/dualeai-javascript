// The site on Cloudflare Workers. `DUALEAI_TOKEN` is a secret of the Worker, and `DUALEAI_AGENT_ID` a variable.
import { createSdk, type DualeAISDK } from "dualeai";
import { answer } from "./site.ts";

let sdk: DualeAISDK | undefined;

export default {
  fetch(request: Request, env: { DUALEAI_TOKEN: string; DUALEAI_AGENT_ID: string }): Promise<Response> {
    sdk ??= createSdk({ token: env.DUALEAI_TOKEN, agentId: env.DUALEAI_AGENT_ID });
    return answer(sdk, request);
  },
};
