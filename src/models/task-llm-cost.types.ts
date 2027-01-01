// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { AgentId } from "./agent-id.types.js";
import type { Currency } from "./currency.types.js";
import type { ExecutorId } from "./executor-id.types.js";
import type { TaskId } from "./task-id.types.js";
import type { TaskStartedAt } from "./task-outcome.types.js";
/**
 * Names one Task of an Agent Identity.
 */
export type TaskRef = { agent_id: AgentId; task_id: TaskId; started_at?: TaskStartedAt | undefined };
/**
 * You cannot read this Task.
 */
export type TaskLLMCostForbidden = { result: "forbidden"; task: TaskRef };
/**
 * The part of an Agent Identity's activity: Work, Memory or Safety.
 */
export type LLMCostCategory = "work" | "memory" | "safety";
/**
 * Model cost and tokens of one category, in the currency of the entry that holds it.
 */
export type LLMCostByCategory = { category: LLMCostCategory; total_cost: number; total_tokens: number };
/**
 * Cost of priced model calls in one currency. The amount is never converted.
 */
export type TaskCostByCurrency = { currency: Currency; total_cost: number; categories: LLMCostByCategory[] };
/**
 * The LLM cost of a Task.
 */
export type TaskLLMCostFound = { result: "found"; task: TaskRef; cost_by_currency: TaskCostByCurrency[] };
/**
 * No Task that started is recorded under these identifiers.
 */
export type TaskLLMCostNotFound = { result: "not_found"; task: TaskRef };
/**
 * The answer for one Task of the request.
 */
export type TaskLLMCostEntry = TaskLLMCostFound | TaskLLMCostNotFound | TaskLLMCostForbidden;
/**
 * The LLM cost of each Task of the request.
 */
export type TaskListLLMCostResponse = { tasks: TaskLLMCostEntry[] };
/**
 * Priced model calls for one model and provider.
 */
export type TaskModelUsage = { model: string; provider: string; calls: number };
/**
 * Cost, tokens and models of the priced model calls of some work.
 */
export type TaskLLMUsage = {
  cost_by_currency: TaskCostByCurrency[];
  input_tokens: number;
  output_tokens: number;
  models: TaskModelUsage[];
};
/**
 * The LLM cost of an Executor.
 */
export type ExecutorLLMCostFound = {
  result: "found";
  executor_id: ExecutorId;
  own: TaskLLMUsage;
  combined: TaskLLMUsage;
};
/**
 * The Task has no such Executor.
 */
export type ExecutorLLMCostNotFound = { result: "not_found"; executor_id: ExecutorId };
/**
 * The answer for one Executor of the request.
 */
export type ExecutorLLMCostEntry = ExecutorLLMCostFound | ExecutorLLMCostNotFound;
/**
 * The LLM cost of each Executor of the request, and of all of them together.
 */
export type ExecutorListLLMCostResponse = { executors: ExecutorLLMCostEntry[]; combined: TaskLLMUsage };
/**
 * The LLM cost of each Task, or of each Executor, that the request lists.
 */
export type TaskLLMCostsResponse = TaskListLLMCostResponse | ExecutorListLLMCostResponse;
/**
 * Read the LLM cost of each Executor of a list, all of one Task.
 */
export type ExecutorListLLMCostQueryRequest = { task: TaskRef; executor_ids: ExecutorId[] };
/**
 * Read the LLM cost of each Task of a list.
 */
export type TaskListLLMCostQueryRequest = { tasks: TaskRef[] };
/**
 * Read the LLM cost of a list of Tasks, or of a list of Executors of one Task.
 */
export type TaskLLMCostsQueryRequest = TaskListLLMCostQueryRequest | ExecutorListLLMCostQueryRequest;
