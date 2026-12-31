// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
/**
 * Three-letter uppercase currency code, such as USD, EUR or GBP.
 */
export const currencySchema = z
  .string()
  .refine((value) => Array.from(value).length >= 3, "Enter at least 3 characters")
  .refine((value) => Array.from(value).length <= 3, "Use 3 characters or fewer")
  .refine((value) => value === "" || new RegExp("^[A-Z]{3}$", "u").test(value), "Use the same format as USD")
  .meta({
    minLength: 3,
    maxLength: 3,
    title: "Currency",
    description: "Three-letter uppercase currency code, such as USD, EUR or GBP.",
    examples: ["USD", "EUR", "GBP", "JPY"],
  });
export default currencySchema;
