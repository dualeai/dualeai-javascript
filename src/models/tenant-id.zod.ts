// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
/**
 * Unique identifier of a tenant. A Tenant separates access, configuration, usage, cost, Tasks, and records inside one deployment.
 */
export const tenantIdSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 3, "Enter at least 3 characters")
  .refine((value) => Array.from(value).length <= 50, "Use 50 characters or fewer")
  .refine(
    (value) => value === "" || new RegExp("^[a-zA-Z][a-zA-Z0-9_-]*$", "u").test(value),
    "Use the same format as company-a",
  )
  .meta({
    minLength: 3,
    maxLength: 50,
    title: "TenantId",
    description:
      "Unique identifier of a tenant. A Tenant separates access, configuration, usage, cost, Tasks, and records inside one deployment.",
    examples: ["company-a", "company-b"],
  });
export default tenantIdSchema;
