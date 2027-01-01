// Continues a Task, and asks the second one for a typed result. Needs DUALEAI_TOKEN and DUALEAI_AGENT_ID.
import { createSdk } from "dualeai";
import { z } from "zod";

const Chapter = z.object({ title: z.string(), sentences: z.array(z.string()) });

const sdk = createSdk();
const story = await sdk.ask("Write a three-sentence story about a friendly robot.");
console.log(await story.result());

const next = await story.next("Add a princess, then give a title and exactly three sentences.", { result: Chapter });
const { title, sentences } = await next.result();
console.log(`${title}\n${sentences.join("\n")}`);
