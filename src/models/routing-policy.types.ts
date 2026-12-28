// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { Capability } from "./capability.types.js";
/**
 * Preferences for one Task that guide the choice among eligible Model Routes. A Model Route connects Duale AI to one model at a provider, with its endpoint, credential, and prices. These preferences never make a route eligible or ineligible.
 */
export type RoutingPolicy = {
  target_accuracy?: number | null | undefined;
  target_permissiveness?: number | null | undefined;
  cost_sensitivity?: number | null | undefined;
  speed_preference?: number | null | undefined;
  required_capabilities?: Capability[] | undefined;
  preferred_capabilities?: Capability[] | undefined;
};
