// The site on AWS Lambda, behind a function URL whose invoke mode is RESPONSE_STREAM.
// Needs DUALEAI_TOKEN and DUALEAI_AGENT_ID.
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createSdk } from "dualeai";
import { answer } from "./site.ts";

/** What the example reads of the event of a function URL. */
interface FunctionUrlEvent {
  rawPath: string;
  headers: Record<string, string>;
  cookies?: string[];
  body?: string;
  isBase64Encoded: boolean;
  requestContext: { domainName: string; http: { method: string } };
}
/** Lambda gives this object to the Node functions that it runs. */
declare const awslambda: {
  streamifyResponse(handler: (event: FunctionUrlEvent, response: Writable) => Promise<void>): unknown;
  HttpResponseStream: {
    from(response: Writable, start: { statusCode: number; headers: Record<string, string> }): Writable;
  };
};

const sdk = createSdk();

export const handler = awslambda.streamifyResponse(async (event, response) => {
  const { domainName, http } = event.requestContext;
  const request = new Request(`https://${domainName}${event.rawPath}`, {
    method: http.method,
    headers: {
      cookie: event.cookies?.join("; ") ?? "",
      "sec-fetch-site": event.headers["sec-fetch-site"] ?? "",
    },
    ...(event.body !== undefined && { body: Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8") }),
  });
  const { status, headers, body } = await answer(sdk, request);
  const page = awslambda.HttpResponseStream.from(response, {
    statusCode: status,
    headers: Object.fromEntries(headers),
  });
  // Lambda sends the status with the first write, even an empty one.
  if (body !== null) return pipeline(body, page);
  page.write("");
  page.end();
});
