// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
/**
 * Identity that acted: `user:{id}` or `agent:{id}`. An identity-provider alias is not accepted.
 */
export const identityCanonicalActorSchema = z
  .string()
  .refine((value) => new RegExp("^(user|agent):[A-Za-z0-9][A-Za-z0-9_-]*$", "u").test(value), "Use a valid format")
  .meta({
    description: "Identity that acted: `user:{id}` or `agent:{id}`. An identity-provider alias is not accepted.",
  });
/**
 * Canonical identity of the user or Agent Identity that performed an action.
 */
export const identitySchema = identityCanonicalActorSchema.meta({
  title: "Identity",
  description: "Canonical identity of the user or Agent Identity that performed an action.",
});
export default identitySchema;
