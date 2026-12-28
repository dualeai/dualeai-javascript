// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { capabilitySchema } from "./capability.zod.js";
import { generatedClosedObjectSchema, generatedNullable, generatedNumberSchema, generatedOptional } from "./runtime.js";
/**
 * Preferences for one Task that guide the choice among eligible Model Routes. A Model Route connects Duale AI to one model at a provider, with its endpoint, credential, and prices. These preferences never make a route eligible or ineligible.
 */
export const routingPolicySchema = generatedClosedObjectSchema({
  target_accuracy: generatedOptional(
    generatedNullable(generatedNumberSchema.gte(0).lte(1)).meta({
      description:
        "Desired emphasis on differences in model capability. Values toward 1.0 increasingly favor the most capable models. 0.0 lowers the emphasis that Duale AI applies on its own. Use higher values when mistakes carry greater business cost. When omitted or null, Duale AI applies its own emphasis. On a continuation, omitting it keeps the parent's value, and null clears it.",
      examples: [0.7, 0.85, 0.95, 1, null],
      default: null,
    }),
  ),
  target_permissiveness: generatedOptional(
    generatedNullable(generatedNumberSchema.gte(0).lte(1)).meta({
      description:
        "Desired willingness to answer sensitive but allowed requests. 0.0 favors models that more often withhold or qualify answers. 0.5 balances withholding and directness. 1.0 favors direct engagement. When omitted or null, no permissiveness preference applies. On a continuation, omitting it keeps the parent's value, and null clears it.",
      examples: [0.2, 0.5, 0.8, null],
      default: null,
    }),
  ),
  cost_sensitivity: generatedOptional(
    generatedNullable(generatedNumberSchema.gte(0).lte(1)).meta({
      description:
        "Importance of a lower estimated request cost. 0.0 and null add no preference between model prices. Values toward 1.0 increasingly favor cheaper routes, and they can trade model capability for a large price reduction. When omitted on a new Task, a light preference for lower model prices applies. On a continuation, omitting it keeps the parent's value, and null clears it.",
      examples: [0, 0.2, 0.5, 0.8, 1, null],
      default: null,
    }),
  ),
  speed_preference: generatedOptional(
    generatedNullable(generatedNumberSchema.gte(0).lte(1)).meta({
      description:
        "Desired emphasis on faster responses. Values toward 1.0 increasingly favor faster routes. 0.0 lowers the emphasis on speed that Duale AI applies on its own. When omitted or null, Duale AI applies its own balance. On a continuation, omitting it keeps the parent's value, and null clears it.",
      examples: [0.2, 0.5, 0.7, 0.9, null],
      default: null,
    }),
  ),
  required_capabilities: generatedOptional(
    z.array(capabilitySchema).meta({
      description:
        "Work capacities that the Task requires of whoever executes it. Routing prefers routes that have every listed capability. When no route that can take the request has all of them, the Task runs on the closest match. When omitted, no capability is required. On a continuation, omitting it keeps the parent's list, and an empty list clears it.",
      default: [],
    }),
  ),
  preferred_capabilities: generatedOptional(
    z.array(capabilitySchema).meta({
      description:
        "Work capacities that would help the Task. The stronger a route is for one of them, compared with the other routes that can take the request, the more routing prefers it. No route is excluded. When omitted, no capability is preferred. On a continuation, omitting it keeps the parent's list, and an empty list clears it.",
      default: [],
    }),
  ),
}).meta({
  title: "RoutingPolicy",
  description:
    "Preferences for one Task that guide the choice among eligible Model Routes. A Model Route connects Duale AI to one model at a provider, with its endpoint, credential, and prices. These preferences never make a route eligible or ineligible.",
  examples: [
    {
      target_accuracy: 0.9,
    },
    {
      target_accuracy: 0.85,
      cost_sensitivity: 0.2,
      speed_preference: 0.7,
      required_capabilities: ["code", "long_context"],
    },
    {
      target_accuracy: 0.95,
      cost_sensitivity: 0.9,
      required_capabilities: ["problem_solving", "long_context"],
      preferred_capabilities: ["agentic", "long_context"],
    },
  ],
});
export default routingPolicySchema;
