import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DualeAIConnectionError } from "../dist/exceptions.js";
import {
  bridgeBridgeTaskCompletedResponseSchema as completedSchema,
  bridgeBridgeTaskErrorResponseSchema as errorSchema,
  bridgeBridgeTaskStoppedResponseSchema as stoppedSchema,
} from "../dist/models/bridge.zod.js";
import { problemDetailsSchema } from "../dist/models/problem-details.zod.js";
import { readWire, readWireAround } from "../dist/wire.js";

const timestamp = "2026-12-27T10:00:00.123456Z";
const completed = (data: unknown) => ({
  type: "task.completed",
  timestamp,
  result: { completion: null, validated_data: data },
});

describe("what an answer has that this version does not know", () => {
  it("accepts an unknown field at any depth", () => {
    const answer = {
      type: "task.error",
      timestamp,
      later: { a: [1] },
      data: {
        title: "Conflict",
        status: 409,
        detail: "Busy",
        error_code: "CONFLICT",
        errors: [{ message: "m", details: "d", field: null, later: true }],
      },
    };
    assert.deepEqual(readWire(errorSchema, answer, "task.error"), answer);
  });

  it("keeps a new word of a closed list, beside an unknown field", () => {
    const stopped = { type: "task.stopped", timestamp, cause: "administrator", reason: "Closed", later: 1 };
    assert.deepEqual(readWire(stoppedSchema, stopped, "task.stopped"), stopped);
    const known = { title: "t", status: 500, detail: "d", error_code: "NEW_CODE", error_category: "network" };
    // JavaScript rounds such a number, which the schemas refuse wherever it stands.
    const problem = { ...known, later: { ids: [2 ** 60] } };
    assert.deepEqual(readWire(problemDetailsSchema, problem, "a refusal"), problem);
  });

  it("does not take a wrong value for a new word", () => {
    const stopped = { type: "task.stopped", timestamp, cause: 7, reason: "Closed" };
    assert.throws(() => readWire(stoppedSchema, stopped, "task.stopped"), /task\.stopped\.cause/);
    assert.throws(
      () => readWire(stoppedSchema, { ...stopped, type: "task.ended", cause: "stop_request" }, "event"),
      /event\.type/,
    );
  });

  it("leaves the value that it was given as it was", () => {
    const value = { ...completed({ a: 1 }), later: 1 };
    readWire(completedSchema, value, "task.completed");
    assert.deepEqual(value, { ...completed({ a: 1 }), later: 1 });
  });
});

describe("the result of a customer", () => {
  const read = (data: unknown) =>
    readWireAround(completedSchema, { ...completed(data), later: 1 }, "task.completed", ["result", "validated_data"]);

  it("comes back whole: any key, any number of JSON, in ordinary objects", () => {
    const text =
      '{"later":null,"type":"x","avogadro":6.02214076e23,"rows":[{"id":12345678901234567890}],"__proto__":{"a":1}}';
    const { validated_data } = read(JSON.parse(text)).result;
    assert.deepEqual(validated_data, JSON.parse(text));
    assert.equal(Object.getPrototypeOf(validated_data), Object.prototype);
  });

  it("is refused when it is no object, with what stands around it", () => {
    for (const wrong of [5, "a", [1], undefined]) assert.throws(() => read(wrong), /\.result\.validated_data\b/);
    const around = { ...completed({ a: 1 }), timestamp: 5 };
    assert.throws(
      () => readWireAround(completedSchema, around, "task.completed", ["result", "validated_data"]),
      /\.timestamp\b/,
    );
  });
});

describe("an answer that is wrong", () => {
  const secret = "the text of a customer";
  const refusal = (value: unknown) => {
    try {
      readWire(completedSchema, value, "task.completed");
    } catch (error) {
      assert(error instanceof DualeAIConnectionError);
      return error;
    }
    assert.fail("the answer was accepted");
  };

  it("is refused for good, with the place and never the value", () => {
    const error = refusal({
      type: "task.completed",
      timestamp: secret,
      result: { completion: "a", validated_data: null },
    });
    assert.match(error.message, /task\.completed\.timestamp\b/);
    assert.equal(error.retryable, false);
    const everything = [error.message, error.stack, String(error.cause), JSON.stringify(error)].join();
    assert(!everything.includes(secret));
  });

  it("is refused when a wrong value stands beside an unknown field", () => {
    const error = refusal({
      ...completed(null),
      later: 1,
      result: { completion: { secret }, validated_data: null, later: 1 },
    });
    assert.match(error.message, /task\.completed\.result\.completion\b/);
  });

  it("is refused when a field is missing", () => {
    assert.match(refusal({ type: "task.completed", timestamp }).message, /task\.completed\.result\b/);
    assert.match(refusal(null).message, /task\.completed\b/);
  });
});
