// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { CanonicalActor } from "./identity.types.js";
import type { GeneratedJsonValue } from "./runtime.js";
import type { TenantId } from "./tenant-id.types.js";
/**
 * Authorization grants and the identifiers that describe access to resources.
 */
export type Authz = GeneratedJsonValue;
/**
 * Group, user, or Agent Identity that a policy is bound to. Use a group, user, or agent prefix followed by one identifier. The value names one subject and accepts no wildcard pattern.
 */
export type AuthzBindingSubject = string;
/**
 * Action pattern covered by a grant. Use `*` for every action, a complete action such as `library:read`, or one trailing `*` for an action prefix such as `library:*`.
 */
export type AuthzGrantAction = string;
/**
 * Effect applied when a grant matches. A matching deny takes precedence over matching allows.
 */
export type AuthzGrantDecision = "allow" | "deny";
/**
 * Identity or identity pattern that can receive a grant. It accepts every AuthzGrantSubject form. A grant to one user can also name that user by an identity-provider alias: `user:` followed by the alias. A wildcard pattern cannot use an alias.
 */
export type AuthzGrantTargetSubject = string;
/**
 * Grant to apply to a resource, including its subject, action pattern, and effect.
 */
export type AuthzGrantInput = {
  subject: AuthzGrantTargetSubject;
  action: AuthzGrantAction;
  effect: AuthzGrantDecision;
};
/**
 * Identity or identity pattern that a grant names, in canonical form. Use `*` for all identities, `{kind}:*` for every identity of one kind, or `{kind}:{identifier}` for one user or Agent Identity. To match an identifier prefix, end the identifier with a single trailing `*`. The value accepts no group subject and no identity-provider alias.
 */
export type AuthzGrantSubject = string;
/**
 * Warning reported after a grant is created. The grant succeeded, and the warning blocks nothing: use it to review the grant's effect.
 */
export type AuthzGrantWarning = "deny_covers_the_writer";
/**
 * Result of creating a grant, including its identifier, creation time, and any non-blocking warnings.
 */
export type AuthzGrantWriteResponse = { id: string; created_at: string; warnings: AuthzGrantWarning[] };
/**
 * Lowercase name of an authorization group. Separate words with hyphens or underscores.
 */
export type AuthzGroupName = string;
/**
 * One action that a policy can grant, named in full. A pattern such as `library:*` belongs in a grant, not here.
 */
export type AuthzPermissionAction =
  | "agent:continue_task"
  | "agent:create"
  | "agent:create_task"
  | "agent:create_token"
  | "agent:delete"
  | "agent:deregister_process"
  | "agent:heartbeat"
  | "agent:manage_tools"
  | "agent:mint_token"
  | "agent:read"
  | "agent:read_task"
  | "agent:read_token"
  | "agent:register_tools"
  | "agent:revoke_token"
  | "agent:stop_task"
  | "agent:update"
  | "agent:view_memory"
  | "audit:export_events"
  | "audit:read_events"
  | "audit:read_proof"
  | "billing:deactivate_coupons"
  | "billing:generate_coupons"
  | "billing:read"
  | "billing:read_coupons"
  | "billing:read_legal_names"
  | "billing:read_usage"
  | "billing:write"
  | "config:create_config"
  | "config:delete_config"
  | "config:read_config"
  | "config:update_config"
  | "library:admin"
  | "library:delete"
  | "library:read"
  | "library:upload"
  | "library:write"
  | "profile:delete_group"
  | "profile:delete_policy"
  | "profile:delete_tenant"
  | "profile:manage_binding"
  | "profile:manage_group"
  | "profile:manage_member"
  | "profile:manage_policy"
  | "profile:manage_tenant"
  | "profile:manage_tier"
  | "profile:read_agent"
  | "profile:read_group"
  | "profile:read_member"
  | "profile:read_policy"
  | "profile:read_tenant_administrators"
  | "profile:read_tenants"
  | "tools:read_catalog";
/**
 * Lowercase name of an authorization policy. Separate words with hyphens or underscores.
 */
export type AuthzPolicyName = string;
/**
 * Identifier of the resource covered by a grant. Treat the value as opaque. It cannot contain { or }.
 */
export type AuthzResourceId = string;
/**
 * Resource category used in authorization checks, such as `library`.
 */
export type AuthzResourceType = string;
/**
 * Grant currently associated with one resource. It identifies the tenant, resource, subject, action pattern, effect, creator, and creation time.
 */
export type AuthzResourceGrant = {
  tenant_id: TenantId;
  resource_type: AuthzResourceType;
  resource_id: AuthzResourceId;
  subject: AuthzGrantSubject;
  action: AuthzGrantAction;
  effect: AuthzGrantDecision;
  id: string;
  created_by: CanonicalActor;
  created_at: string;
};
/**
 * Active grants associated with one resource.
 */
export type AuthzResourceGrantListResponse = { grants: AuthzResourceGrant[] };
