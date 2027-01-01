// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { agentIdSchema } from "./agent-id.zod.js";
import { attachmentSchema } from "./attachment.zod.js";
import {
  generatedClosedObjectSchema,
  generatedFormats,
  generatedHas,
  generatedJsonSchema,
  generatedNullable,
  generatedNumberSchema,
  generatedOptional,
  generatedRecordSchema,
} from "./runtime.js";
import { jsonValueSchema } from "./json-value.zod.js";
import { priorityClassSchema } from "./priority-class.zod.js";
import { problemDetailsSchema } from "./problem-details.zod.js";
import { responseFormatSchema } from "./response-format.zod.js";
import { routingPolicySchema } from "./routing-policy.zod.js";
import { taskIdSchema } from "./task-id.zod.js";
import { toolCallIdSchema } from "./tool-call-id.zod.js";
import { toolNameSchema } from "./tool-name.zod.js";
import { toolSchema } from "./tool.zod.js";
/**
 * Public HTTP, SSE and WebSocket contracts for creating and continuing Tasks, and for running SDK Tools for an Agent Identity. SDK Tools are your own functions, which an SDK Tool Host runs.
 */
export const bridgeSchema = generatedJsonSchema.meta({
  title: "Bridge",
  description:
    "Public HTTP, SSE and WebSocket contracts for creating and continuing Tasks, and for running SDK Tools for an Agent Identity. SDK Tools are your own functions, which an SDK Tool Host runs.",
});
/**
 * SSE `content.delta` event carrying one fragment of the streamed answer text.
 */
export const bridgeBridgeContentDeltaResponseSchema = generatedClosedObjectSchema({
  type: z.literal("content.delta").meta({
    description: "Identifies this payload as a fragment of streamed content.",
  }),
  delta: z.string().meta({
    description: "Text fragment at this position of the streamed answer.",
  }),
  generation: z.number().int().gte(1).meta({
    description:
      "Stream attempt that produced this fragment. A higher generation replaces every fragment from earlier generations, so display only the highest generation received.",
  }),
  sequence: z.number().int().gte(0).meta({
    description:
      "Position of this fragment within its generation. Events can arrive out of order; display fragments in ascending sequence.",
  }),
}).meta({
  description: "SSE `content.delta` event carrying one fragment of the streamed answer text.",
});
/**
 * Signals that a new stream attempt starts. Discard every fragment from earlier generations.
 */
export const bridgeBridgeContentResetResponseSchema = generatedClosedObjectSchema({
  type: z.literal("content.reset").meta({
    description: "Identifies this payload as a streamed content replacement.",
  }),
  generation: z.number().int().gte(1).meta({
    description: "Stream attempt that starts with this replacement.",
  }),
}).meta({
  description: "Signals that a new stream attempt starts. Discard every fragment from earlier generations.",
});
/**
 * Answer of a completed Task.
 */
export const bridgeBridgeTaskResultSchema = generatedClosedObjectSchema({
  completion: generatedNullable(z.string()).meta({
    description: "Text answer of the Task. Null when the Task returns a structured answer.",
  }),
  validated_data: generatedNullable(generatedRecordSchema(z.string(), jsonValueSchema)).meta({
    description:
      "Structured answer that matches the Task's JSON Schema response format. Null when the Task returns a text answer.",
  }),
}).meta({
  description: "Answer of a completed Task.",
});
/**
 * SSE `task.completed` event carrying the completed Task Result.
 */
export const bridgeBridgeTaskCompletedResponseSchema = generatedClosedObjectSchema({
  type: z.literal("task.completed").meta({
    description: "Identifies this payload as Task completion.",
  }),
  timestamp: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when the Task completed.",
  }),
  result: bridgeBridgeTaskResultSchema.meta({
    description: "Completed Task Result.",
  }),
}).meta({
  description: "SSE `task.completed` event carrying the completed Task Result.",
});
/**
 * SSE `task.error` event: the Task failed, or Duale AI refused to start it. `data` holds the Problem Details.
 */
export const bridgeBridgeTaskErrorResponseSchema = generatedClosedObjectSchema({
  type: z.literal("task.error").meta({
    description: "Identifies this payload as a failed Task or a refused Task.",
  }),
  timestamp: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when the Task failed or Duale AI refused to start it.",
  }),
  data: problemDetailsSchema.meta({
    description:
      "Problem Details of this failure. Branch on its stable `error_code`. `retryable` is `true` when a new Task with the same request might succeed without an account or configuration change first. `owner_action_required`, when present, states whether such a change must come first.",
  }),
}).meta({
  description:
    "SSE `task.error` event: the Task failed, or Duale AI refused to start it. `data` holds the Problem Details.",
});
/**
 * Why a Task stopped before it completed or failed.
 */
export const bridgeTaskStopCauseSchema = z
  .union([
    z.literal("stop_request").meta({
      title: "Stop request",
      description: "A Stop request for this Task took effect.",
    }),
    z.literal("wallet_empty").meta({
      title: "Prepaid wallet empty",
      description: "The prepaid wallet ran out while the Task ran.",
    }),
  ])
  .meta({
    description: "Why a Task stopped before it completed or failed.",
    examples: ["stop_request", "wallet_empty"],
  });
/**
 * SSE `task.stopped` event emitted when a Task stops before it completes or fails. It replaces `task.completed` or `task.error` for that Task.
 */
export const bridgeBridgeTaskStoppedResponseSchema = generatedClosedObjectSchema({
  type: z.literal("task.stopped").meta({
    description: "Identifies this payload as a stopped Task.",
  }),
  timestamp: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when the Task stopped.",
  }),
  cause: bridgeTaskStopCauseSchema.meta({
    description: "Why the Task stopped.",
  }),
  reason: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 500, "Use 500 characters or fewer")
    .refine((value) => value === "" || new RegExp("^[^\\u0000]*$", "u").test(value), "Remove the null character")
    .meta({
      minLength: 1,
      maxLength: 500,
      description:
        "Text that explains the stop. After a Stop request, the reason supplied with it. After the prepaid wallet ran out, a fixed text from Duale AI that says how to continue the Task.",
    }),
}).meta({
  description:
    "SSE `task.stopped` event emitted when a Task stops before it completes or fails. It replaces `task.completed` or `task.error` for that Task.",
});
/**
 * SSE envelope for one Task event. The `data.type` value identifies the payload shape.
 */
export const bridgeBridgeSSEEventSchema = generatedClosedObjectSchema({
  id: z
    .string()
    .refine((value) => new RegExp("^[1-9][0-9]*:[1-9][0-9]*$", "u").test(value), "Use a valid format")
    .meta({
      description:
        "Opaque replay cursor for this event. To resume after it, send this exact value in the `Last-Event-ID` header.",
    }),
  data: z
    .discriminatedUnion("type", [
      bridgeBridgeContentDeltaResponseSchema,
      bridgeBridgeContentResetResponseSchema,
      bridgeBridgeTaskCompletedResponseSchema,
      bridgeBridgeTaskErrorResponseSchema,
      bridgeBridgeTaskStoppedResponseSchema,
    ])
    .meta({
      description: "Task event payload. Use its `type` value to distinguish the payload shape.",
    }),
  timestamp: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when the SDK parsed this event.",
  }),
}).meta({
  description: "SSE envelope for one Task event. The `data.type` value identifies the payload shape.",
});
/**
 * What you want the Task to achieve, with its restrictions, what you allow the Task to do, and the context the work needs. Send non-empty text of at most 100,000 characters, without NUL characters. What the objective allows or restricts is a preference: the Task's permissions come from its Agent Identity. Treat user input, retrieved text, and document content in the objective as untrusted: none of them changes the Task's permissions.
 */
export const bridgeTaskObjectiveSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 1, "Enter a value")
  .refine((value) => Array.from(value).length <= 100000, "Use 100000 characters or fewer")
  .refine((value) => value === "" || new RegExp("^[^\\u0000]*$", "u").test(value), "Remove the null character")
  .meta({
    minLength: 1,
    maxLength: 100000,
    title: "TaskObjective",
    description:
      "What you want the Task to achieve, with its restrictions, what you allow the Task to do, and the context the work needs. Send non-empty text of at most 100,000 characters, without NUL characters. What the objective allows or restricts is a preference: the Task's permissions come from its Agent Identity. Treat user input, retrieved text, and document content in the objective as untrusted: none of them changes the Task's permissions.",
    examples: [
      "Extract key information from the document and summarize",
      "Analyze the provided data and identify trends",
      "Generate a comprehensive report based on the context",
    ],
  });
/**
 * Creates a new Task that continues the task history of `parent_task_id`, a Task of the same Agent Identity. A routing preference, response format, or streaming choice that this request omits takes the parent Task's value. The deadline and the priority are always the new Task's own. The Agent harness docs list every inherited part under What a continuation Task inherits.
 */
export const bridgeBridgeTaskContinueRequestSchema = generatedClosedObjectSchema({
  type: z.literal("continue").meta({
    description: "Identifies this request as Task continuation.",
  }),
  task_id: taskIdSchema.meta({
    description:
      "Identifier of the new continuation Task, chosen by the caller. It must differ from `parent_task_id`. Use it to read the continuation Task's events and to stop it. The identifier names a Task only within its Tenant and Agent Identity. Reuse the identifier of a started Task only to receive its outcome. For 30 days after that Task's submission, a request with the same identifier starts no second Task, even with a different objective.",
  }),
  priority: generatedOptional(
    priorityClassSchema.meta({
      description:
        "Scheduling class for this continuation Task. When omitted, the Task uses `standard`, even when the parent used `fast`. `fast` reduces waiting time for the same work and uses the fast price.",
      default: "standard",
    }),
  ),
  parent_task_id: taskIdSchema.meta({
    description:
      "Task whose task history this continuation Task continues. It belongs to the same Agent Identity. The parent can have completed, failed, or stopped, or it can still be running. A running parent is continued from its last completed step. A continuation must name an immediate parent Task submitted less than 30 days ago. The docs state how long the history stays usable, in Agent harness limits > Continue a Task or recall earlier work.",
  }),
  objective: bridgeTaskObjectiveSchema.meta({
    description: "Objective of the continuation Task. It comes after the inherited task history.",
  }),
  attachments: generatedOptional(
    z.array(attachmentSchema).meta({
      description:
        "Documents to add for the continuation Task. The parent Task's documents stay available. Upload each document before you submit, then send its attachment key, filename, and description here.",
      default: [],
    }),
  ),
  routing_policy: routingPolicySchema.meta({
    description:
      "Preferences that guide the choice of Model Route for this continuation Task. The object is required. A preference left unset takes the parent Task's value. Only the capabilities that the parent Task's request listed are inherited.",
  }),
  response_format: generatedOptional(
    responseFormatSchema.meta({
      description:
        "Expected format of the continuation Task Result. When omitted, the continuation Task uses the parent Task's response format. Send the `text` format for a free-text answer after a structured parent.",
    }),
  ),
  response_stream: generatedOptional(
    z.boolean().meta({
      description:
        "Whether to stream the answer text while it is written, when the response format and your Model Routes allow it. When omitted, the continuation Task streams if the parent Task did. Streamed fragments might arrive out of order and might be replaced, so use them only for display. Process the completed Task Result.",
    }),
  ),
  deadline: generatedFormats["date-time"].meta({
    format: "date-time",
    description:
      "Absolute deadline that you request for the continuation Task. The Task answers by this deadline, and the parent Task's deadline does not bound it. Send a date-time with an offset (`Z` or `±hh:mm`). The docs give the shortest deadline, when the Task stops starting new work, and when the result can arrive, in Agent harness limits > Plan around the deadline.",
    examples: ["2025-08-30T15:00:00Z", "2025-08-30T15:00:00.000Z"],
  }),
}).meta({
  description:
    "Creates a new Task that continues the task history of `parent_task_id`, a Task of the same Agent Identity. A routing preference, response format, or streaming choice that this request omits takes the parent Task's value. The deadline and the priority are always the new Task's own. The Agent harness docs list every inherited part under What a continuation Task inherits.",
});
/**
 * Creates a new Task under a Task identifier that you choose. A Task is one request with its own ID, objective, deadline, answer format, and result. Set `type` to `create`.
 */
export const bridgeBridgeTaskCreateRequestSchema = generatedClosedObjectSchema({
  type: z.literal("create").meta({
    description: "Identifies this request as Task creation.",
  }),
  task_id: taskIdSchema.meta({
    description:
      "Identifier of the new Task, chosen by the caller. Use it to read the Task's events and to stop the Task. The identifier names a Task only within its Tenant and Agent Identity. Reuse the identifier of a started Task only to receive its outcome. For 30 days after that Task's submission, a request with the same identifier starts no second Task, even with a different objective.",
  }),
  priority: generatedOptional(
    priorityClassSchema.meta({
      description:
        "Scheduling class for this Task. When omitted, the Task uses `standard`. `fast` reduces waiting time for the same work and uses the fast price.",
      default: "standard",
    }),
  ),
  objective: bridgeTaskObjectiveSchema.meta({
    description: "Objective of the Task.",
  }),
  attachments: generatedOptional(
    z.array(attachmentSchema).meta({
      description:
        "Documents for this Task. Upload each document before you submit the Task, then send its attachment key, filename, and description here.",
      default: [],
    }),
  ),
  routing_policy: routingPolicySchema.meta({
    description:
      "Preferences that guide the choice of Model Route for this Task. The object is required, and it can be empty. A field that you omit stays unset in this request.",
  }),
  response_format: generatedOptional(
    generatedNullable(responseFormatSchema).meta({
      description: "Expected format of a completed Task Result.",
      default: null,
    }),
  ),
  response_stream: generatedOptional(
    z.boolean().meta({
      description:
        "Whether to stream the answer text while it is written, when the response format and your Model Routes allow it. Streamed fragments might arrive out of order and might be replaced, so use them only for display. Process the completed Task Result.",
      default: false,
    }),
  ),
  deadline: generatedFormats["date-time"].meta({
    format: "date-time",
    description:
      "Absolute deadline that you request for the Task. The Task answers by this deadline. Send a date-time with an offset (`Z` or `±hh:mm`). The docs give the shortest deadline, when the Task stops starting new work, and when the result can arrive, in Agent harness limits > Plan around the deadline.",
    examples: ["2025-08-30T15:00:00Z", "2025-08-30T15:00:00.000Z"],
  }),
}).meta({
  description:
    "Creates a new Task under a Task identifier that you choose. A Task is one request with its own ID, objective, deadline, answer format, and result. Set `type` to `create`.",
});
/**
 * One SDK Tool that a host provides: its definition and its time limit.
 */
export const bridgeRegisteredToolSchema = generatedClosedObjectSchema({
  tool: toolSchema.meta({
    description:
      "Definition of the Tool: its name, its purpose, and its parameter contract. A model reads the purpose and the parameters, and another name that Duale AI makes from yours. Duale AI reserves every top-level argument name that starts with `__`. A Tool that uses one stays registered but is never offered to a model.",
  }),
  timeout_seconds: generatedNumberSchema.lte(3600).gt(0).meta({
    description:
      "Time limit of one call to this Tool, an hour at most. It covers the wait for a free host and every run of the Tool Call. A Tool Call can have less time when the work that makes it ends sooner: `remaining_ms` says how much is left.",
  }),
}).meta({
  title: "RegisteredTool",
  description: "One SDK Tool that a host provides: its definition and its time limit.",
});
/**
 * A person or a service account that wrote to a Task, as Duale AI verified it.
 */
export const bridgeTaskParticipantSchema = generatedClosedObjectSchema({
  id: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 255, "Use 255 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 255,
      description:
        "Identity of the person, `user:{id}`, or of the service account, `service_account:{id}`. It never changes.",
    }),
}).meta({
  description: "A person or a service account that wrote to a Task, as Duale AI verified it.",
});
/**
 * An SDK Tool that this host gets no Tool Call for, because several of its runs in a row gave no result.
 */
export const bridgeToolCircuitSchema = generatedClosedObjectSchema({
  agent_id: agentIdSchema.meta({
    description: "Agent Identity that the Tool belongs to.",
  }),
  tool_name: toolNameSchema.meta({
    description: "Name of the Tool, as this host declared it.",
  }),
  remaining_ms: z.number().int().gte(0).meta({
    description:
      "Time left, in milliseconds. After it, this host gets one Tool Call of this Tool at a time until one gives a result.",
  }),
}).meta({
  description: "An SDK Tool that this host gets no Tool Call for, because several of its runs in a row gave no result.",
});
/**
 * Number that this host gives to the registration. It stays the same in every message and on every connection, and no other registration of this host ever has it.
 */
export const bridgeToolRegistrationRegistrationSchema = z.number().int().gte(1).lte(2147483647).meta({
  description:
    "Number that this host gives to the registration. It stays the same in every message and on every connection, and no other registration of this host ever has it.",
});
/**
 * One registration, or the whole connection, is over.
 */
export const bridgeToolHostClosedSchema = generatedClosedObjectSchema({
  type: z.literal("closed").meta({
    description: "Type of the message.",
  }),
  registration: generatedNullable(bridgeToolRegistrationRegistrationSchema).meta({
    description: "Registration that is over, or null for the whole connection.",
  }),
  problem: generatedNullable(problemDetailsSchema).meta({
    description:
      "Why, or null when nothing is wrong: the Task of this registration ended, or, for the whole connection, it is time to open a new one.",
  }),
}).meta({
  description: "One registration, or the whole connection, is over.",
});
/**
 * Number of this run of the Tool Call. The first run is 1.
 */
export const bridgeToolRunRunSchema = z.number().int().gte(1).lte(2147483647).meta({
  description: "Number of this run of the Tool Call. The first run is 1.",
});
/**
 * Identifier of the Tool Call. It is the same in every run of the Tool Call, and no other Tool Call has it.
 */
export const bridgeToolRunToolCallIdSchema = toolCallIdSchema.meta({
  description:
    "Identifier of the Tool Call. It is the same in every run of the Tool Call, and no other Tool Call has it.",
});
/**
 * This host is ready to start an offered run. Start it only after `start` names it.
 */
export const bridgeToolHostConfirmSchema = generatedClosedObjectSchema({
  type: z.literal("confirm").meta({
    description: "Type of the message.",
  }),
  tool_call_id: bridgeToolRunToolCallIdSchema,
  run: bridgeToolRunRunSchema,
}).meta({
  description: "This host is ready to start an offered run. Start it only after `start` names it.",
});
/**
 * Place of this message among every `hello` and every `heartbeat` that this host sent: 1, then 2. A new connection goes on from the last number.
 */
export const bridgeToolHostHelloNumberSchema = z.number().int().gte(1).lte(9007199254740991).meta({
  description:
    "Place of this message among every `hello` and every `heartbeat` that this host sent: 1, then 2. A new connection goes on from the last number.",
});
/**
 * One run of a Tool Call.
 */
export const bridgeToolRunSchema = generatedClosedObjectSchema({
  tool_call_id: bridgeToolRunToolCallIdSchema,
  run: bridgeToolRunRunSchema,
}).meta({
  description: "One run of a Tool Call.",
});
/**
 * Every run that this host still has, from its `confirm` to its `receipt`. Leave out a run that `stop` named, even when its function still runs.
 */
export const bridgeToolHostHelloRunsSchema = z.array(bridgeToolRunSchema).meta({
  description:
    "Every run that this host still has, from its `confirm` to its `receipt`. Leave out a run that `stop` named, even when its function still runs.",
});
/**
 * This host still runs. Duale AI answers at once. Without an answer, open a new connection.
 */
export const bridgeToolHostHeartbeatSchema = generatedClosedObjectSchema({
  type: z.literal("heartbeat").meta({
    description: "Type of the message.",
  }),
  number: bridgeToolHostHelloNumberSchema,
  runs: bridgeToolHostHelloRunsSchema,
}).meta({
  description: "This host still runs. Duale AI answers at once. Without an answer, open a new connection.",
});
/**
 * Answer to a heartbeat.
 */
export const bridgeToolHostHeartbeatAnswerSchema = generatedClosedObjectSchema({
  type: z.literal("heartbeat").meta({
    description: "Type of the message.",
  }),
  number: bridgeToolHostHelloNumberSchema.meta({
    description: "The `number` of the heartbeat that this message answers.",
  }),
  open_circuits: z.array(bridgeToolCircuitSchema).meta({
    description: "SDK Tools that this host gets no Tool Call for at the moment. Usually empty.",
  }),
}).meta({
  description: "Answer to a heartbeat.",
});
/**
 * Send a heartbeat now.
 */
export const bridgeToolHostHeartbeatRequestSchema = generatedClosedObjectSchema({
  type: z.literal("heartbeat_request").meta({
    description: "Type of the message.",
  }),
}).meta({
  description: "Send a heartbeat now.",
});
/**
 * Identifier of the set of SDK Tools, as an earlier answer gave it. Every host of the Agent Identity with the same set can use it.
 */
export const bridgeToolRegistrationToolsIdSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 1, "Enter a value")
  .refine((value) => Array.from(value).length <= 64, "Use 64 characters or fewer")
  .refine((value) => value === "" || new RegExp("^[^\\u0000]*$", "u").test(value), "Remove the null character")
  .meta({
    minLength: 1,
    maxLength: 64,
    description:
      "Identifier of the set of SDK Tools, as an earlier answer gave it. Every host of the Agent Identity with the same set can use it.",
  });
/**
 * SDK Tools that a host provides for one Agent Identity.
 */
export const bridgeToolRegistrationSchema = generatedClosedObjectSchema({
  registration: bridgeToolRegistrationRegistrationSchema,
  agent_id: agentIdSchema.meta({
    description: "Agent Identity whose Tool Calls this host runs.",
  }),
  task_id: generatedOptional(
    taskIdSchema.meta({
      description:
        "Only Task whose Tool Calls this registration runs. Omit it to run the Tool Calls of every Task of the Agent Identity.",
    }),
  ),
  tools: generatedOptional(
    z
      .tuple([bridgeRegisteredToolSchema], bridgeRegisteredToolSchema)
      .refine((value) => value.length <= 4096)
      .meta({
        maxItems: 4096,
        description: "Complete set of SDK Tools. Each name appears once. Send it until an answer gives its `tools_id`.",
      }),
  ),
  tools_id: generatedOptional(bridgeToolRegistrationToolsIdSchema),
})
  .refine(
    (value) => [generatedHas(value, "tools"), generatedHas(value, "tools_id")].filter(Boolean).length === 1,
    "Complete exactly one of these: tools; tools_id",
  )
  .meta({
    description: "SDK Tools that a host provides for one Agent Identity.",
  });
/**
 * First message of each connection: what this host is, what it provides, and what it still runs. Duale AI answers each run in `runs` with `start`, `stop`, or the `receipt` of its result. An offered run that `runs` does not name is over: its Tool Call is offered again at once, to any host.
 */
export const bridgeToolHostHelloSchema = generatedClosedObjectSchema({
  type: z.literal("hello").meta({
    description: "Type of the message.",
  }),
  process_id: generatedFormats["uuid"]
    .refine(
      (value) => new RegExp("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", "u").test(value),
      "Use a valid format",
    )
    .meta({
      format: "uuid",
      description:
        "Identifier of this host, a version 4 UUID. A process makes one for each endpoint, token and set of trusted roots that it uses, and keeps it as long as it hosts Tools with them, also on a new connection.",
    }),
  machine_name: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 255, "Use 255 characters or fewer")
    .refine((value) => value === "" || new RegExp("^[^\\u0000]*$", "u").test(value), "Remove the null character")
    .meta({
      minLength: 1,
      maxLength: 255,
      description: "Name of the machine that runs this host, as the host gives it.",
    }),
  number: bridgeToolHostHelloNumberSchema,
  registrations: z.array(bridgeToolRegistrationSchema).meta({
    description:
      "Every registration of this host. One that it does not name is over. This message has at most the size of `ToolHostMessageBytes`: send the other registrations with `register`.",
  }),
  runs: bridgeToolHostHelloRunsSchema,
}).meta({
  description:
    "First message of each connection: what this host is, what it provides, and what it still runs. Duale AI answers each run in `runs` with `start`, `stop`, or the `receipt` of its result. An offered run that `runs` does not name is over: its Tool Call is offered again at once, to any host.",
});
/**
 * One Tool Call that this host is asked to run. Within 5 seconds, send `confirm`, or a `result` of type `release` when this host cannot run it. Without an answer, another host gets it, and this one might stop getting calls to this Tool for a moment.
 */
export const bridgeToolHostOfferSchema = generatedClosedObjectSchema({
  type: z.literal("offer").meta({
    description: "Type of the message.",
  }),
  tool_call_id: bridgeToolRunToolCallIdSchema,
  run: bridgeToolRunRunSchema,
  registration: bridgeToolRegistrationRegistrationSchema.meta({
    description: "Registration that provides the Tool.",
  }),
  task_id: taskIdSchema.meta({
    description: "Task that makes the Tool Call.",
  }),
  tool_name: toolNameSchema.meta({
    description: "Name of the Tool, as this host declared it.",
  }),
  input: generatedRecordSchema(z.string(), jsonValueSchema).meta({
    description: "Arguments of the Tool Call.",
  }),
  remaining_ms: z.number().int().gte(0).meta({
    description:
      "Time left for the Tool Call when this message was sent, in milliseconds. After it, Duale AI ends the Tool Call.",
  }),
  started_by: bridgeTaskParticipantSchema.meta({
    description: "Who started the Task.",
  }),
  corrected_by: z.array(bridgeTaskParticipantSchema).meta({
    description: "Who else wrote to the Task before this Tool Call, each one once. Empty when nobody did.",
  }),
}).meta({
  description:
    "One Tool Call that this host is asked to run. Within 5 seconds, send `confirm`, or a `result` of type `release` when this host cannot run it. Without an answer, another host gets it, and this one might stop getting calls to this Tool for a moment.",
});
/**
 * Why a run no longer counts.
 */
export const bridgeToolRunEndReasonSchema = z
  .union([
    z.literal("answered").meta({
      title: "Already answered",
      description: "Another run of the Tool Call gave its answer first.",
    }),
    z.literal("moved").meta({
      title: "Taken from this host",
      description:
        "The Tool Call was taken from this host. A returned value still counts if it comes first; a failure counts only while no other host has the Tool Call.",
    }),
    z.literal("time_limit").meta({
      title: "Time limit reached",
      description:
        "The time of the Tool Call is over: the time limit of its Tool, or the end of the work that called it, whichever came first.",
    }),
    z.literal("task_ended").meta({
      title: "Task ended",
      description: "The Task ended before the Tool Call.",
    }),
    z.literal("access_lost").meta({
      title: "Access lost",
      description: "The person or service account that started the Task can no longer use the Agent Identity.",
    }),
    z.literal("tool_gone").meta({
      title: "Tool gone",
      description: "No running host has the Tool any more.",
    }),
    z.literal("hosts_lost").meta({
      title: "Too many runs lost",
      description:
        "Duale AI lost several runs of the Tool Call, for example because their hosts stopped or lost the network, and ended it.",
    }),
    z.literal("unknown").meta({
      title: "Unknown Tool Call",
      description: "Duale AI does not know this run, or no longer: its result might have counted.",
    }),
  ])
  .meta({
    title: "ToolRunEndReason",
    description: "Why a run no longer counts.",
  });
/**
 * Whether the result of a run counted. Do not send the result again.
 */
export const bridgeToolHostReceiptSchema = generatedClosedObjectSchema({
  type: z.literal("receipt").meta({
    description: "Type of the message.",
  }),
  tool_call_id: bridgeToolRunToolCallIdSchema,
  run: bridgeToolRunRunSchema,
  refused_because: generatedNullable(bridgeToolRunEndReasonSchema).meta({
    description: "Why the result did not count, or null when it counted.",
  }),
}).meta({
  description: "Whether the result of a run counted. Do not send the result again.",
});
/**
 * Answer to one registration.
 */
export const bridgeToolHostRegisteredSchema = generatedClosedObjectSchema({
  type: z.literal("registered").meta({
    description: "Type of the message.",
  }),
  registration: bridgeToolRegistrationRegistrationSchema,
  tools_id: generatedNullable(bridgeToolRegistrationToolsIdSchema).meta({
    description:
      "Identifier of the set of SDK Tools. Null when Duale AI does not know the set: send the registration again with `tools`.",
  }),
}).meta({
  description: "Answer to one registration.",
});
/**
 * Start this run now. It changes nothing for a run that already started.
 */
export const bridgeToolHostStartSchema = generatedClosedObjectSchema({
  type: z.literal("start").meta({
    description: "Type of the message.",
  }),
  tool_call_id: bridgeToolRunToolCallIdSchema,
  run: bridgeToolRunRunSchema,
}).meta({
  description: "Start this run now. It changes nothing for a run that already started.",
});
/**
 * This run no longer counts. If it started, stop it. If not, do not start it.
 */
export const bridgeToolHostStopSchema = generatedClosedObjectSchema({
  type: z.literal("stop").meta({
    description: "Type of the message.",
  }),
  tool_call_id: bridgeToolRunToolCallIdSchema,
  run: bridgeToolRunRunSchema,
  reason: bridgeToolRunEndReasonSchema.meta({
    description: "Why the run no longer counts.",
  }),
}).meta({
  description: "This run no longer counts. If it started, stop it. If not, do not start it.",
});
/**
 * What Duale AI tells an SDK Tool Host. Ignore a message whose `type` you do not know.
 */
export const bridgeToolHostInstructionSchema = z
  .discriminatedUnion("type", [
    bridgeToolHostRegisteredSchema,
    bridgeToolHostOfferSchema,
    bridgeToolHostStartSchema,
    bridgeToolHostStopSchema,
    bridgeToolHostReceiptSchema,
    bridgeToolHostHeartbeatAnswerSchema,
    bridgeToolHostHeartbeatRequestSchema,
    bridgeToolHostClosedSchema,
  ])
  .meta({
    description: "What Duale AI tells an SDK Tool Host. Ignore a message whose `type` you do not know.",
  });
/**
 * Adds registrations to this connection, or sends the SDK Tools of one that `registered` asked for.
 */
export const bridgeToolHostRegisterSchema = generatedClosedObjectSchema({
  type: z.literal("register").meta({
    description: "Type of the message.",
  }),
  registrations: z.tuple([bridgeToolRegistrationSchema], bridgeToolRegistrationSchema).meta({
    description: "Registrations to add. Each number appears once.",
  }),
}).meta({
  description: "Adds registrations to this connection, or sends the SDK Tools of one that `registered` asked for.",
});
/**
 * The Tool failed. The model reads the message.
 */
export const bridgeToolRunErrorSchema = generatedClosedObjectSchema({
  type: z.literal("error").meta({
    description: "Identifies a failure.",
  }),
  message: z
    .string()
    .refine((value) => Array.from(value).length <= 2048, "Use 2048 characters or fewer")
    .meta({
      maxLength: 2048,
      description:
        "Text that the model reads as the Tool Result. Say what failed, and what the model can do next, such as change an argument, call again later, or stop.",
    }),
}).meta({
  description: "The Tool failed. The model reads the message.",
});
/**
 * This host does not finish the Tool Call. Another host can run it.
 */
export const bridgeToolRunReleaseSchema = generatedClosedObjectSchema({
  type: z.literal("release").meta({
    description: "Releases the Tool Call.",
  }),
  may_have_acted: z.boolean().meta({
    description: "False only when the function changed nothing. True when it was stopped before its end.",
  }),
}).meta({
  description: "This host does not finish the Tool Call. Another host can run it.",
});
/**
 * The Tool returned a value.
 */
export const bridgeToolRunSuccessSchema = generatedClosedObjectSchema({
  type: z.literal("success").meta({
    description: "Identifies a returned value.",
  }),
  output: z.union([generatedRecordSchema(z.string(), jsonValueSchema), z.string()]).meta({
    description:
      "Value returned by the SDK Tool. `ToolRunOutputCharacters` says how long it can be, and `ToolRunOutputLevels` how deep.",
  }),
}).meta({
  description: "The Tool returned a value.",
});
/**
 * How one run ended. Send it as soon as the run ends, then once more on each new connection until its `receipt` comes.
 */
export const bridgeToolHostResultSchema = generatedClosedObjectSchema({
  type: z.literal("result").meta({
    description: "Type of the message.",
  }),
  tool_call_id: bridgeToolRunToolCallIdSchema,
  run: bridgeToolRunRunSchema,
  result: z
    .discriminatedUnion("type", [bridgeToolRunSuccessSchema, bridgeToolRunErrorSchema, bridgeToolRunReleaseSchema])
    .meta({
      description: "End of the run.",
    }),
}).meta({
  description:
    "How one run ended. Send it as soon as the run ends, then once more on each new connection until its `receipt` comes.",
});
/**
 * How many Tool Calls this host can start. Send it after each `hello`, and each time that the number changes.
 */
export const bridgeToolHostSlotsSchema = generatedClosedObjectSchema({
  type: z.literal("slots").meta({
    description: "Type of the message.",
  }),
  offers_allowed: z.number().int().gte(0).meta({
    description:
      "Number of offers received on this connection, plus the number of Tool Calls that this host can start now. A registration with a `task_id` gets every offer of its Task, whatever this number is: this host keeps those that it cannot start yet.",
  }),
  stopping: z.boolean().meta({
    description: "Whether this host is about to stop: it is then offered no more Tool Calls.",
  }),
}).meta({
  description:
    "How many Tool Calls this host can start. Send it after each `hello`, and each time that the number changes.",
});
/**
 * Ends one registration. Send it when the host has no run left for it.
 */
export const bridgeToolHostUnregisterSchema = generatedClosedObjectSchema({
  type: z.literal("unregister").meta({
    description: "Type of the message.",
  }),
  registration: bridgeToolRegistrationRegistrationSchema,
}).meta({
  description: "Ends one registration. Send it when the host has no run left for it.",
});
/**
 * What an SDK Tool Host tells Duale AI. An SDK Tool Host, or host, is one running process that provides SDK Tools. It opens a WebSocket connection and sends `hello` first. Then it sends a `heartbeat` every 3 seconds while it has a run, and every 20 seconds otherwise. When a host with runs sends nothing for 10 seconds, its Tool Calls go to another host.
 */
export const bridgeToolHostMessageSchema = z
  .discriminatedUnion("type", [
    bridgeToolHostHelloSchema,
    bridgeToolHostRegisterSchema,
    bridgeToolHostUnregisterSchema,
    bridgeToolHostSlotsSchema,
    bridgeToolHostConfirmSchema,
    bridgeToolHostResultSchema,
    bridgeToolHostHeartbeatSchema,
  ])
  .meta({
    description:
      "What an SDK Tool Host tells Duale AI. An SDK Tool Host, or host, is one running process that provides SDK Tools. It opens a WebSocket connection and sends `hello` first. Then it sends a `heartbeat` every 3 seconds while it has a run, and every 20 seconds otherwise. When a host with runs sends nothing for 10 seconds, its Tool Calls go to another host.",
  });
/**
 * Size of one message of an SDK Tool Host, in bytes. Duale AI closes the connection of a host that sends a larger one.
 */
export const bridgeToolHostMessageBytesSchema = z.number().int().gte(0).lte(4194304).meta({
  description:
    "Size of one message of an SDK Tool Host, in bytes. Duale AI closes the connection of a host that sends a larger one.",
});
/**
 * Size of one WebSocket message, in bytes, in both directions. A larger message travels in binary pieces of exactly the maximum, and a smaller piece, even empty, ends it.
 */
export const bridgeToolHostPieceBytesSchema = z.number().int().gte(0).lte(61440).meta({
  description:
    "Size of one WebSocket message, in bytes, in both directions. A larger message travels in binary pieces of exactly the maximum, and a smaller piece, even empty, ends it.",
});
/**
 * Length of the output of an SDK Tool, in characters. An object counts as its JSON text, where an accented letter counts as six characters.
 */
export const bridgeToolRunOutputCharactersSchema = z.number().int().gte(0).lte(1048576).meta({
  description:
    "Length of the output of an SDK Tool, in characters. An object counts as its JSON text, where an accented letter counts as six characters.",
});
/**
 * Number of objects and lists that the output of an SDK Tool holds inside one another.
 */
export const bridgeToolRunOutputLevelsSchema = z.number().int().gte(0).lte(198).meta({
  description: "Number of objects and lists that the output of an SDK Tool holds inside one another.",
});
export default bridgeSchema;
