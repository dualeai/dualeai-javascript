// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import {
  generatedClosedObjectSchema,
  generatedFormats,
  generatedJsonSchema,
  generatedNullable,
  generatedOptional,
} from "./runtime.js";
import { tenantIdSchema } from "./tenant-id.zod.js";
/**
 * Issuance of a platform token, and the values that come with it. The caller derives the token's pre-shared key instead of receiving it.
 */
export const platformTokenSchema = generatedJsonSchema.meta({
  title: "PlatformToken",
  description:
    "Issuance of a platform token, and the values that come with it. The caller derives the token's pre-shared key instead of receiving it.",
});
/**
 * Duale AI assurance level of the sign-in that obtained this token. An Agent Identity reaches at most 'aal2'.
 */
export const platformTokenAssuranceLevelSchema = z
  .union([
    z.literal("aal1"),
    z.literal("aal2"),
    z.literal("aal3").meta({
      description: "Highest Duale AI assurance level: public-key multi-factor authentication.",
    }),
  ])
  .meta({
    description:
      "Duale AI assurance level of the sign-in that obtained this token. An Agent Identity reaches at most 'aal2'.",
  });
/**
 * Requests a platform token. A Human Identity identifies itself with an identity-provider access token. An Agent Identity identifies itself with its API token. The caller supplies the public half of a new ephemeral key pair.
 */
export const platformTokenPlatformTokenIssueRequestSchema = generatedClosedObjectSchema({
  tenant_id: generatedOptional(
    generatedNullable(tenantIdSchema).meta({
      description:
        "Tenant that this token acts within. A Human Identity must send it, because it can hold several tenant memberships. An Agent Identity can omit it, because its API token already identifies its single tenant. When an Agent Identity sends a tenant, it must match that token's tenant.",
    }),
  ),
  client_public_key: z
    .string()
    .refine((value) => new RegExp("^[0-9a-f]{64}$", "u").test(value), "Use a valid format")
    .meta({
      description:
        "Caller's ephemeral X25519 public key, 32 bytes as 64 lowercase hex characters. Use a fresh key pair for each issuance: reusing one makes two tokens share a pre-shared key.",
    }),
}).meta({
  description:
    "Requests a platform token. A Human Identity identifies itself with an identity-provider access token. An Agent Identity identifies itself with its API token. The caller supplies the public half of a new ephemeral key pair.",
});
/**
 * Public identifier of one platform token, sent with every request made with it. It is not a secret.
 */
export const platformTokenPlatformTokenKeyIdentifierSchema = z
  .string()
  .refine((value) => new RegExp("^[0-9a-f]{128}$", "u").test(value), "Use a valid format")
  .meta({
    description: "Public identifier of one platform token, sent with every request made with it. It is not a secret.",
  });
/**
 * Issued platform token. The caller derives the token's pre-shared key from `issuer_public_key` and its own ephemeral private key. Then it sends `psk_id` with that key on each request.
 */
export const platformTokenPlatformTokenIssueResponseSchema = generatedClosedObjectSchema({
  psk_id: platformTokenPlatformTokenKeyIdentifierSchema,
  issuer_public_key: z
    .string()
    .refine((value) => new RegExp("^[0-9a-f]{64}$", "u").test(value), "Use a valid format")
    .meta({
      description:
        "Public key of this issuance, 32 bytes as 64 lowercase hex characters. The caller completes the key exchange with this key and its own ephemeral private key.",
    }),
  identity: z.string().meta({
    description:
      "Canonical subject that this token acts as, resolved at issuance: 'user:{user_id}' or 'agent:{agent_id}'. It never holds an identity-provider alias.",
  }),
  tenant_id: tenantIdSchema.meta({
    description: "Tenant that every request made with this token acts within.",
  }),
  assurance_level: platformTokenAssuranceLevelSchema,
  valid_until: generatedFormats["date-time"].meta({
    format: "date-time",
    description:
      "Time when the token expires. A revoked token stops working earlier, so the caller must handle a refusal at any time.",
  }),
}).meta({
  description:
    "Issued platform token. The caller derives the token's pre-shared key from `issuer_public_key` and its own ephemeral private key. Then it sends `psk_id` with that key on each request.",
});
export default platformTokenSchema;
