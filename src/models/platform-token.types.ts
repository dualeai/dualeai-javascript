// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { CanonicalActor } from "./identity.types.js";
import type { GeneratedJsonValue } from "./runtime.js";
import type { TenantId } from "./tenant-id.types.js";
/**
 * Issuance of a platform token, and the values that come with it. The caller derives the token's pre-shared key instead of receiving it.
 */
export type PlatformToken = GeneratedJsonValue;
/**
 * Duale AI assurance level of the sign-in that obtained this token. A service account reaches at most 'aal2'.
 */
export type AssuranceLevel = "aal1" | "aal2" | "aal3";
/**
 * Requests a platform token. A user signs in with an identity-provider access token, and a service account with a service token. The caller supplies the public half of a new ephemeral key pair.
 */
export type PlatformTokenIssueRequest = { tenant_id?: TenantId | null | undefined; client_public_key: string };
/**
 * Public identifier of one platform token, sent with every request made with it. It is not a secret.
 */
export type PlatformTokenKeyIdentifier = string;
/**
 * Issued platform token. The caller derives the token's pre-shared key from `issuer_public_key` and its own ephemeral private key. Then it sends `psk_id` with that key on each request.
 */
export type PlatformTokenIssueResponse = {
  psk_id: PlatformTokenKeyIdentifier;
  issuer_public_key: string;
  identity: CanonicalActor;
  tenant_id: TenantId;
  assurance_level: AssuranceLevel;
  valid_until: string;
};
