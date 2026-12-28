// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
/**
 * Public identifier of an Agent Identity, unique within one Tenant. An Agent Identity is the identity your application runs as.
 */
export const agentIdSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 3, "Enter at least 3 characters")
  .refine((value) => Array.from(value).length <= 50, "Use 50 characters or fewer")
  .refine(
    (value) => value === "" || new RegExp("^[a-zA-Z][a-zA-Z0-9_-]*$", "u").test(value),
    "Use the same format as agent-a",
  )
  .meta({
    minLength: 3,
    maxLength: 50,
    title: "AgentId",
    description:
      "Public identifier of an Agent Identity, unique within one Tenant. An Agent Identity is the identity your application runs as.",
    examples: ["agent-a", "agent-b"],
  });
export default agentIdSchema;
