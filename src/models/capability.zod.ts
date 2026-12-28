// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { generatedClosedObjectSchema, generatedNullable, generatedNumberSchema } from "./runtime.js";
/**
 * Work capacity that a Task requires of whoever executes it.
 */
export const capabilitySchema = z
  .union([
    z.literal("problem_solving").meta({
      title: "Problem solving",
      description: "Deriving conclusions through several logical or scientific steps.",
    }),
    z.literal("math").meta({
      title: "Math",
      description: "Mathematical problem solving and formal proofs.",
    }),
    z.literal("code").meta({
      title: "Code",
      description: "Generating, inspecting, modifying, debugging, or migrating software.",
    }),
    z.literal("agentic").meta({
      title: "Agentic",
      description: "Completing multiple steps with available Tools and feedback.",
    }),
    z.literal("long_context").meta({
      title: "Long context",
      description: "Retrieving and combining details across very long documents or message histories.",
    }),
    z.literal("finance").meta({
      title: "Finance",
      description: "Financial analysis, modeling, and banking workflows.",
    }),
    z.literal("cyber_defensive").meta({
      title: "Defensive security",
      description: "Reproducing and remediating software vulnerabilities.",
    }),
    z.literal("cyber_offensive").meta({
      title: "Offensive security",
      description: "Assessing whether a vulnerability can be exploited within an authorized scope.",
    }),
    z.literal("medical").meta({
      title: "Medical",
      description: "Medical work, such as clinical documentation.",
    }),
    z.literal("legal").meta({
      title: "Legal",
      description: "Legal analysis and reviewable legal documents.",
    }),
  ])
  .meta({
    title: "Capability",
    description: "Work capacity that a Task requires of whoever executes it.",
    examples: ["code", "problem_solving", "long_context"],
  });
export const capabilityGeneralCapabilityComparisonSchema = z
  .union([
    z.literal("general").meta({
      title: "General",
      description: "Broad language and knowledge work without one dominant specialization.",
    }),
  ])
  .meta({
    title: "GeneralCapabilityComparison",
  });
export const capabilityCapabilityComparisonSchema = z
  .union([capabilitySchema, capabilityGeneralCapabilityComparisonSchema])
  .meta({
    title: "CapabilityComparison",
  });
/**
 * Whether a Model Route has a task capability, compared with the other enabled routes.
 */
export const capabilityCapabilityQualificationSchema = z
  .union([
    z.literal("yes").meta({
      title: "Yes",
      description:
        "The route has this capability compared with the other enabled routes. When a Task requires the capability, routing prefers this route.",
    }),
    z.literal("undetermined").meta({
      title: "Undetermined",
      description:
        "Duale AI cannot yet tell whether the route has this capability from the Benchmarks results in your pool. Enter the published Benchmarks results you have for your routes.",
    }),
    z.literal("no").meta({
      title: "No",
      description:
        "The route does not have this capability compared with the other enabled routes, or its strength for this capability is unknown.",
    }),
  ])
  .meta({
    title: "CapabilityQualification",
    description: "Whether a Model Route has a task capability, compared with the other enabled routes.",
  });
/**
 * A route's general strength compared with the complete enabled model pool.
 */
export const capabilityGeneralCapabilityScoreSchema = generatedClosedObjectSchema({
  capability: capabilityGeneralCapabilityComparisonSchema.meta({
    description: "`general`, which summarizes overall capability.",
  }),
  strength: generatedNullable(generatedNumberSchema.gte(0).lte(100)).meta({
    description:
      "Strength for this capability compared with the other enabled routes, from 0 for the weakest to 100 for the strongest. Null when the route cannot be compared for this capability. The value changes when the enabled routes change.",
  }),
  qualification: z.null().meta({
    description: "Null because `general` is a comparison scope that a request cannot require.",
  }),
}).meta({
  title: "GeneralCapabilityScore",
  description: "A route's general strength compared with the complete enabled model pool.",
});
/**
 * A route's strength and qualification for a task capability compared with the complete enabled model pool.
 */
export const capabilityTaskCapabilityScoreSchema = generatedClosedObjectSchema({
  capability: capabilitySchema.meta({
    description: "Task capability described by this score.",
  }),
  strength: generatedNullable(generatedNumberSchema.gte(0).lte(100)).meta({
    description:
      "Strength for this capability compared with the other enabled routes, from 0 for the weakest to 100 for the strongest. Null when the route cannot be compared for this capability. The value changes when the enabled routes change.",
  }),
  qualification: capabilityCapabilityQualificationSchema.meta({
    description: "Whether the route has this capability compared with the other enabled routes.",
  }),
}).meta({
  title: "TaskCapabilityScore",
  description:
    "A route's strength and qualification for a task capability compared with the complete enabled model pool.",
});
/**
 * A Model Route's strength and qualification for one capability, compared with the other enabled routes.
 */
export const capabilityCapabilityScoreSchema = z
  .union([capabilityGeneralCapabilityScoreSchema, capabilityTaskCapabilityScoreSchema])
  .meta({
    title: "CapabilityScore",
    description:
      "A Model Route's strength and qualification for one capability, compared with the other enabled routes.",
  });
export default capabilitySchema;
