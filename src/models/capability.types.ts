// Auto-generated from JSON schemas
// ⚠️ Never edit manually
/**
 * Work capacity that a Task requires of whoever executes it.
 */
export type Capability =
  | "problem_solving"
  | "math"
  | "code"
  | "agentic"
  | "long_context"
  | "finance"
  | "cyber_defensive"
  | "cyber_offensive"
  | "medical"
  | "legal";
export type GeneralCapabilityComparison = "general";
export type CapabilityComparison = Capability | GeneralCapabilityComparison;
/**
 * Whether a Model Route has a task capability, compared with the other enabled routes.
 */
export type CapabilityQualification = "yes" | "undetermined" | "no";
/**
 * A route's general strength compared with the complete enabled model pool.
 */
export type GeneralCapabilityScore = {
  capability: GeneralCapabilityComparison;
  strength: number | null;
  qualification: null;
};
/**
 * A route's strength and qualification for a task capability compared with the complete enabled model pool.
 */
export type TaskCapabilityScore = {
  capability: Capability;
  strength: number | null;
  qualification: CapabilityQualification;
};
/**
 * A Model Route's strength and qualification for one capability, compared with the other enabled routes.
 */
export type CapabilityScore = GeneralCapabilityScore | TaskCapabilityScore;
