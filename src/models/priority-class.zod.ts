// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
/**
 * Scheduling class of a Task. `fast` waits less than `standard` for the same work.
 */
export const priorityClassSchema = z.enum(["standard", "fast"]).meta({
  title: "PriorityClass",
  description: "Scheduling class of a Task. `fast` waits less than `standard` for the same work.",
});
export default priorityClassSchema;
