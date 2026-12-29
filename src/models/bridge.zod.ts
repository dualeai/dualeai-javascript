// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { agentIdSchema } from "./agent-id.zod.js";
import { attachmentSchema } from "./attachment.zod.js";
import {
  generatedClosedObjectSchema,
  generatedFormats,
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
import { toolSchema } from "./tool.zod.js";
/**
 * Public HTTP and SSE contracts for creating and continuing Tasks, submitting Tool Results, and managing SDK Tools for an Agent Identity. SDK Tools are your own functions, which an SDK Tool Host runs.
 */
export const bridgeSchema = generatedJsonSchema.meta({
  title: "Bridge",
  description:
    "Public HTTP and SSE contracts for creating and continuing Tasks, submitting Tool Results, and managing SDK Tools for an Agent Identity. SDK Tools are your own functions, which an SDK Tool Host runs.",
});
/**
 * Reports that one SDK process is shutting down. Its Tools stay available for a short time after it stops.
 */
export const bridgeAgentDeregistrationMessageSchema = generatedClosedObjectSchema({
  agent_id: agentIdSchema.meta({
    description: "Agent Identity this lifecycle request acts on. The caller needs permission for this action on it.",
  }),
  process_id: generatedFormats["uuid"].meta({
    format: "uuid",
    description: "Identifier of this SDK process, the same on each of its requests.",
  }),
  deregistration_publication_id: generatedFormats["uuid"].meta({
    format: "uuid",
    description: "Identifier of this shutdown notice. Reuse it when you retry the same notice.",
  }),
  reason: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 100, "Use 100 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 100,
      description: "Short reason why the SDK process is shutting down.",
    }),
  time: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when this shutdown notice was created.",
  }),
}).meta({
  title: "AgentDeregistrationMessage",
  description:
    "Reports that one SDK process is shutting down. Its Tools stay available for a short time after it stops.",
});
/**
 * Whether this SDK process can serve registered Tool Calls.
 */
export const bridgeHeartbeatStatusSchema = z
  .union([
    z.literal("healthy").meta({
      description: "Renews Tool availability.",
    }),
    z.literal("degraded").meta({
      description: "Renews Tool availability.",
    }),
    z.literal("unhealthy").meta({
      description: "Does not renew Tool availability.",
    }),
  ])
  .meta({
    description: "Whether this SDK process can serve registered Tool Calls.",
    examples: ["healthy", "degraded", "unhealthy"],
  });
/**
 * Reports whether one SDK process can continue serving its registered Tools.
 */
export const bridgeAgentHeartbeatMessageSchema = generatedClosedObjectSchema({
  agent_id: agentIdSchema.meta({
    description: "Agent Identity this lifecycle request acts on. The caller needs permission for this action on it.",
  }),
  process_id: generatedFormats["uuid"].meta({
    format: "uuid",
    description: "Identifier of this SDK process, the same on each of its requests.",
  }),
  status: bridgeHeartbeatStatusSchema.meta({
    description:
      "Readiness reported for this SDK process. `healthy` and `degraded` renew Tool availability; `unhealthy` does not.",
  }),
  time: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when this heartbeat was created.",
  }),
  config_hash: z
    .string()
    .refine((value) => new RegExp("^[a-f0-9]{64}$", "u").test(value), "Use a valid format")
    .meta({
      description: "Fingerprint of the Tool set that this process last registered.",
    }),
  heartbeat_publication_id: generatedFormats["uuid"].meta({
    format: "uuid",
    description: "Identifier of this heartbeat. Reuse it when you retry the same heartbeat.",
  }),
}).meta({
  title: "AgentHeartbeatMessage",
  description: "Reports whether one SDK process can continue serving its registered Tools.",
});
/**
 * Times at which Duale AI received and answered the heartbeat.
 */
export const bridgeAgentHeartbeatResponseSchema = generatedClosedObjectSchema({
  server_received_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when Duale AI received the heartbeat request.",
  }),
  server_sent_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when Duale AI sent the heartbeat response.",
  }),
  client_sent_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "The heartbeat's `time`, returned unchanged.",
  }),
}).meta({
  title: "AgentHeartbeatResponse",
  description: "Times at which Duale AI received and answered the heartbeat.",
});
/**
 * Registration of one SDK Tool for an Agent Identity. `tool` describes the callable Tool. `timeout_seconds` limits how long its result can be accepted.
 */
export const bridgeRegisteredToolSchema = generatedClosedObjectSchema({
  tool: toolSchema.meta({
    description:
      "Tool Definition that a model reads, including its name, purpose, and parameter contract. Duale AI reserves every top-level argument name that starts with `__`. A Tool that uses one stays registered but is never offered to a model.",
  }),
  timeout_seconds: generatedNumberSchema.lte(3600).gt(0).meta({
    description:
      "Maximum time for one call to this Tool to return its result. At that time the SDK stops waiting, but it cannot interrupt a synchronous callable that has already started.",
  }),
}).meta({
  title: "RegisteredTool",
  description:
    "Registration of one SDK Tool for an Agent Identity. `tool` describes the callable Tool. `timeout_seconds` limits how long its result can be accepted.",
});
/**
 * Registers the complete set of Tools that one SDK process serves for its Agent Identity.
 */
export const bridgeAgentRegistrationMessageSchema = generatedClosedObjectSchema({
  agent_id: agentIdSchema.meta({
    description: "Agent Identity this lifecycle request acts on. The caller needs permission for this action on it.",
  }),
  process_id: generatedFormats["uuid"].meta({
    format: "uuid",
    description: "Identifier of this SDK process, the same on each of its requests.",
  }),
  tools: z.array(bridgeRegisteredToolSchema).max(4096).meta({
    maxItems: 4096,
    description: "Complete set of SDK Tool registrations that this SDK process serves.",
  }),
  config_hash: z
    .string()
    .refine((value) => new RegExp("^[a-f0-9]{64}$", "u").test(value), "Use a valid format")
    .meta({
      description: "Fingerprint of the complete Tool set in this registration.",
    }),
  manifest_publication_id: generatedFormats["uuid"].meta({
    format: "uuid",
    description: "Identifier of this registration. Reuse it when you retry the same registration.",
  }),
  time: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when this registration was created.",
  }),
  sdk_version: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .refine((value) => Array.from(value).length <= 100, "Use 100 characters or fewer")
    .meta({
      minLength: 1,
      maxLength: 100,
      description: "Version of the SDK that created this registration.",
    }),
}).meta({
  title: "AgentRegistrationMessage",
  description: "Registers the complete set of Tools that one SDK process serves for its Agent Identity.",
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
 * SSE `tool.use` event that asks for a Tool to run.
 */
export const bridgeBridgeToolUseResponseSchema = generatedClosedObjectSchema({
  type: z.literal("tool.use").meta({
    description: "Identifies this payload as a Tool Call.",
  }),
  timestamp: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when this event was emitted.",
  }),
  tool_call_id: toolCallIdSchema.meta({
    description: "Identifier to return unchanged in the corresponding successful or failed Tool Result.",
  }),
  name: z.string().meta({
    description: "Name of the Tool that the Tool Call requests.",
  }),
  input: generatedRecordSchema(z.string(), jsonValueSchema).meta({
    description: "Arguments carried by the Tool Call.",
  }),
  deadline_at: generatedNullable(generatedFormats["date-time"]).meta({
    format: "date-time",
    description:
      "Absolute deadline for returning the Tool Result of a call to an SDK Tool. `null` when this Tool Call is not routed to an SDK Tool.",
  }),
}).meta({
  description: "SSE `tool.use` event that asks for a Tool to run.",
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
      bridgeBridgeToolUseResponseSchema,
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
 * Failed result for one Tool Call.
 */
export const bridgeBridgeToolResultErrorSchema = generatedClosedObjectSchema({
  type: z.literal("error").meta({
    description: "Identifies this Tool Result as failed.",
  }),
  tool_call_id: toolCallIdSchema.meta({
    description: "Identifier of the Tool Call that this result answers. Match it within the Task that owns the call.",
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
  description: "Failed result for one Tool Call.",
});
/**
 * Successful result for one Tool Call.
 */
export const bridgeBridgeToolResultSuccessSchema = generatedClosedObjectSchema({
  type: z.literal("success").meta({
    description: "Identifies this Tool Result as successful.",
  }),
  tool_call_id: toolCallIdSchema.meta({
    description: "Identifier of the Tool Call that this result answers. Match it within the Task that owns the call.",
  }),
  output: z.union([generatedRecordSchema(z.string(), jsonValueSchema), z.string()]).meta({
    description: "Value returned by the SDK Tool.",
  }),
}).meta({
  description: "Successful result for one Tool Call.",
});
/**
 * Submits Tool Results to the Task whose `tool.use` events requested them. The Task then continues. Set `type` to `tool_results`.
 */
export const bridgeBridgeToolResultsRequestSchema = generatedClosedObjectSchema({
  type: z.literal("tool_results").meta({
    description: "Identifies this request as Tool Result submission.",
  }),
  task_id: taskIdSchema.meta({
    description: "Task whose `tool.use` events these Tool Results answer.",
  }),
  tool_results: z
    .tuple(
      [
        z.union([bridgeBridgeToolResultSuccessSchema, bridgeBridgeToolResultErrorSchema]).meta({
          description: "Tool Result, either success or error.",
        }),
      ],
      z.union([bridgeBridgeToolResultSuccessSchema, bridgeBridgeToolResultErrorSchema]).meta({
        description: "Tool Result, either success or error.",
      }),
    )
    .meta({
      description:
        "One or more Tool Results to submit. `tool_call_id` values must be distinct within the batch. Duplicate values are rejected.",
    }),
}).meta({
  description:
    "Submits Tool Results to the Task whose `tool.use` events requested them. The Task then continues. Set `type` to `tool_results`.",
});
export default bridgeSchema;
