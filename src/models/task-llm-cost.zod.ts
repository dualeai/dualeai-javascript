// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { agentIdSchema } from "./agent-id.zod.js";
import { currencySchema } from "./currency.zod.js";
import { executorIdSchema } from "./executor-id.zod.js";
import { generatedClosedObjectSchema, generatedNumberSchema, generatedOptional } from "./runtime.js";
import { taskIdSchema } from "./task-id.zod.js";
import { taskOutcomeTaskStartedAtSchema } from "./task-outcome.zod.js";
/**
 * Names one Task of an Agent Identity.
 */
export const taskLlmCostTaskRefSchema = generatedClosedObjectSchema({
  agent_id: agentIdSchema.meta({
    description: "Agent Identity of the Task.",
  }),
  task_id: taskIdSchema,
  started_at: generatedOptional(
    taskOutcomeTaskStartedAtSchema.meta({
      description:
        "Start of the Task to read, exactly as an earlier answer gave it. Omit it to read the newest Task with this Task ID.",
    }),
  ),
}).meta({
  description: "Names one Task of an Agent Identity.",
});
/**
 * You cannot read this Task.
 */
export const taskLlmCostTaskLLMCostForbiddenSchema = generatedClosedObjectSchema({
  result: z.literal("forbidden"),
  task: taskLlmCostTaskRefSchema.meta({
    description: "The Task of the request that this entry answers.",
  }),
}).meta({
  description: "You cannot read this Task.",
});
/**
 * The part of an Agent Identity's activity: Work, Memory or Safety.
 */
export const taskLlmCostLLMCostCategorySchema = z
  .union([
    z.literal("work").meta({
      title: "Work",
      description:
        "Carrying out the Agent Identity's Tasks, including the estimate of the Effect of each Tool Call in the Work category.",
    }),
    z.literal("memory").meta({
      title: "Memory",
      description:
        "The Agent Identity's memory: learning from its Tasks and bringing what it learned into them, including the safety checks on that memory and the estimate of the Effect of each Tool Call in the Memory category.",
    }),
    z.literal("safety").meta({
      title: "Safety",
      description:
        "The safety checks of the Agent Identity's Tasks. A check that uses none of your Model Routes carries no model cost.",
    }),
  ])
  .meta({
    title: "LLMCostCategory",
    description: "The part of an Agent Identity's activity: Work, Memory or Safety.",
  });
/**
 * Model cost and tokens of one category, in the currency of the entry that holds it.
 */
export const taskLlmCostLLMCostByCategorySchema = generatedClosedObjectSchema({
  category: taskLlmCostLLMCostCategorySchema,
  total_cost: generatedNumberSchema.gte(0).meta({
    description: "Cost of the category's priced model calls.",
  }),
  total_tokens: z.number().int().gte(0).meta({
    description: "Input and output tokens of the category's priced model calls.",
  }),
}).meta({
  title: "LLMCostByCategory",
  description: "Model cost and tokens of one category, in the currency of the entry that holds it.",
});
/**
 * Cost of priced model calls in one currency. The amount is never converted.
 */
export const taskLlmCostTaskCostByCurrencySchema = generatedClosedObjectSchema({
  currency: currencySchema,
  total_cost: generatedNumberSchema.gte(0).meta({
    description: "Cost of the priced model calls in this currency.",
  }),
  categories: z.array(taskLlmCostLLMCostByCategorySchema).meta({
    description:
      "The cost per category, in this currency. Each category appears once, in the order Work, Memory, Safety.",
  }),
}).meta({
  title: "TaskCostByCurrency",
  description: "Cost of priced model calls in one currency. The amount is never converted.",
});
/**
 * The LLM cost of a Task.
 */
export const taskLlmCostTaskLLMCostFoundSchema = generatedClosedObjectSchema({
  result: z.literal("found"),
  task: taskLlmCostTaskRefSchema.meta({
    description: "The Task of the request that this entry answers.",
  }),
  cost_by_currency: z.array(taskLlmCostTaskCostByCurrencySchema).meta({
    description:
      "Cost of the priced model calls, at the prices of the Model Routes used. It holds one entry per currency, in alphabetical order of currency code. Amounts in different currencies are never added together or converted. Empty when no priced model call is recorded, which does not mean that the work was free. These are not invoiced amounts. The cost can still grow after the Task ends, while the Agent Identity's memory learns from the Task.",
  }),
}).meta({
  description: "The LLM cost of a Task.",
});
/**
 * No Task that started is recorded under these identifiers.
 */
export const taskLlmCostTaskLLMCostNotFoundSchema = generatedClosedObjectSchema({
  result: z.literal("not_found"),
  task: taskLlmCostTaskRefSchema.meta({
    description: "The Task of the request that this entry answers.",
  }),
}).meta({
  description: "No Task that started is recorded under these identifiers.",
});
/**
 * The answer for one Task of the request.
 */
export const taskLlmCostTaskLLMCostEntrySchema = z
  .discriminatedUnion("result", [
    taskLlmCostTaskLLMCostFoundSchema,
    taskLlmCostTaskLLMCostNotFoundSchema,
    taskLlmCostTaskLLMCostForbiddenSchema,
  ])
  .meta({
    description: "The answer for one Task of the request.",
  });
/**
 * The LLM cost of each Task of the request.
 */
export const taskLlmCostTaskListLLMCostResponseSchema = generatedClosedObjectSchema({
  tasks: z.array(taskLlmCostTaskLLMCostEntrySchema).meta({
    description: "One entry for each Task of the request, in the same order.",
  }),
}).meta({
  description: "The LLM cost of each Task of the request.",
});
/**
 * Priced model calls for one model and provider.
 */
export const taskLlmCostTaskModelUsageSchema = generatedClosedObjectSchema({
  model: z.string(),
  provider: z.string(),
  calls: z.number().int().gte(0),
}).meta({
  description: "Priced model calls for one model and provider.",
});
/**
 * Cost, tokens and models of the priced model calls of some work.
 */
export const taskLlmCostTaskLLMUsageSchema = generatedClosedObjectSchema({
  cost_by_currency: z.array(taskLlmCostTaskCostByCurrencySchema).meta({
    description:
      "Cost of the priced model calls, at the prices of the Model Routes used. It holds one entry per currency, in alphabetical order of currency code. Amounts in different currencies are never added together or converted. Empty when no priced model call is recorded, which does not mean that the work was free. These are not invoiced amounts.",
  }),
  input_tokens: z.number().int().gte(0).meta({
    description: "Input tokens of the priced model calls.",
  }),
  output_tokens: z.number().int().gte(0).meta({
    description: "Output tokens of the priced model calls.",
  }),
  models: z.array(taskLlmCostTaskModelUsageSchema),
}).meta({
  description: "Cost, tokens and models of the priced model calls of some work.",
});
/**
 * The LLM cost of an Executor.
 */
export const taskLlmCostExecutorLLMCostFoundSchema = generatedClosedObjectSchema({
  result: z.literal("found"),
  executor_id: executorIdSchema,
  own: taskLlmCostTaskLLMUsageSchema.meta({
    description: "The Executor's own work, without the work that it delegated.",
  }),
  combined: taskLlmCostTaskLLMUsageSchema.meta({
    description: "The Executor's own work and the work that it delegated, directly or through others.",
  }),
}).meta({
  description: "The LLM cost of an Executor.",
});
/**
 * The Task has no such Executor.
 */
export const taskLlmCostExecutorLLMCostNotFoundSchema = generatedClosedObjectSchema({
  result: z.literal("not_found"),
  executor_id: executorIdSchema,
}).meta({
  description: "The Task has no such Executor.",
});
/**
 * The answer for one Executor of the request.
 */
export const taskLlmCostExecutorLLMCostEntrySchema = z
  .discriminatedUnion("result", [taskLlmCostExecutorLLMCostFoundSchema, taskLlmCostExecutorLLMCostNotFoundSchema])
  .meta({
    description: "The answer for one Executor of the request.",
  });
/**
 * The LLM cost of each Executor of the request, and of all of them together.
 */
export const taskLlmCostExecutorListLLMCostResponseSchema = generatedClosedObjectSchema({
  executors: z.array(taskLlmCostExecutorLLMCostEntrySchema).meta({
    description: "One entry for each Executor of the request, in the same order.",
  }),
  combined: taskLlmCostTaskLLMUsageSchema.meta({
    description:
      "The work of all the Executors of the request and the work that they delegated, directly or through others. Each model call counts once, even when the request lists an Executor and another one that it delegated to.",
  }),
}).meta({
  description: "The LLM cost of each Executor of the request, and of all of them together.",
});
/**
 * The LLM cost of each Task, or of each Executor, that the request lists.
 */
export const taskLlmCostSchema = z
  .union([taskLlmCostTaskListLLMCostResponseSchema, taskLlmCostExecutorListLLMCostResponseSchema])
  .meta({
    title: "TaskLLMCostsResponse",
    description: "The LLM cost of each Task, or of each Executor, that the request lists.",
  });
/**
 * Read the LLM cost of each Executor of a list, all of one Task.
 */
export const taskLlmCostExecutorListLLMCostQueryRequestSchema = generatedClosedObjectSchema({
  task: taskLlmCostTaskRefSchema.meta({
    description: "The Task of the Executors.",
  }),
  executor_ids: z.array(executorIdSchema).meta({
    description: "The Executors to read. List any number of Executors of this Task.",
  }),
}).meta({
  description: "Read the LLM cost of each Executor of a list, all of one Task.",
});
/**
 * Read the LLM cost of each Task of a list.
 */
export const taskLlmCostTaskListLLMCostQueryRequestSchema = generatedClosedObjectSchema({
  tasks: z.array(taskLlmCostTaskRefSchema).meta({
    description: "The Tasks to read. List any number of Tasks.",
  }),
}).meta({
  description: "Read the LLM cost of each Task of a list.",
});
/**
 * Read the LLM cost of a list of Tasks, or of a list of Executors of one Task.
 */
export const taskLlmCostTaskLLMCostsQueryRequestSchema = z
  .union([taskLlmCostTaskListLLMCostQueryRequestSchema, taskLlmCostExecutorListLLMCostQueryRequestSchema])
  .meta({
    description: "Read the LLM cost of a list of Tasks, or of a list of Executors of one Task.",
  });
export default taskLlmCostSchema;
