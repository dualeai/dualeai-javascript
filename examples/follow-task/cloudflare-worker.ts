// The site on Cloudflare Workers. The token is a secret of the Worker, `DUALEAI_TOKEN`.
import { createSdk, type DualeAISDK } from "dualeai";
import { answer } from "./site.ts";

let sdk: DualeAISDK | undefined;

export default {
  fetch(request: Request, env: { DUALEAI_TOKEN: string }): Promise<Response> {
    sdk ??= createSdk({ token: env.DUALEAI_TOKEN });
    return answer(sdk, request);
  },
};
