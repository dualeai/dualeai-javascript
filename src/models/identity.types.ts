// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import type { GeneratedJsonValue } from "./runtime.js";
/**
 * An identity that can act: `user:{id}`, `agent:{id}`, or `service_account:{id}`.
 */
export type CanonicalActor = string;
/**
 * Who can act in a Tenant: users, Agent Identities, and service accounts, each written `{kind}:{id}`, as in `agent:finance`. A group never acts: it holds rights for its members.
 */
export type Identities = GeneratedJsonValue;
/**
 * One live Agent Identity.
 */
export type AgentIdentityResponse = {
  id: string;
  type: "agent";
  display: string;
  description: string | null;
  created_at: string;
};
/**
 * Kind of identity that a group can contain.
 */
export type GroupMemberIdentityType = "user" | "agent" | "service_account";
/**
 * Who manages the group's membership.
 */
export type GroupMembershipRule = "manual" | "all_tenant_members" | "all_tenant_agents";
/**
 * Who supplies a group, a policy, or a service account.
 */
export type Origin = "supplied" | "tenant";
/**
 * One group that applies to the Tenant. Its origin says who supplies it.
 */
export type GroupIdentityResponse = {
  id: string;
  type: "group";
  display: string;
  description: string | null;
  created_at: string;
  origin: Origin;
  membership_rule: GroupMembershipRule;
  allowed_identity_types: [GroupMemberIdentityType, ...GroupMemberIdentityType[]];
  authorization_resource: string;
};
/**
 * Kind of an entry in the list of identities and groups.
 */
export type IdentityKind = "agent" | "user" | "service_account" | "group";
/**
 * Options for listing the identities and groups of a Tenant.
 */
export type IdentityListQuery = {
  search?: string | undefined;
  types?: string | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
  sort?: "created_at" | "display" | undefined;
  order?: "asc" | "desc" | undefined;
  exclude?: string | undefined;
  member?: CanonicalActor | undefined;
};
/**
 * One live service account.
 */
export type ServiceAccountIdentityResponse = {
  id: string;
  type: "service_account";
  display: string;
  description: string | null;
  created_at: string;
  origin: Origin;
  last_used_at: string | null;
};
/**
 * State of a user's membership in a Tenant.
 */
export type MemberState = "active" | "suspended" | "removed";
/**
 * One user who is a member of the Tenant.
 */
export type UserIdentityResponse = {
  id: string;
  type: "user";
  display: string;
  created_at: string;
  state: MemberState;
};
/**
 * One entry of the list: a user, an Agent Identity, a service account, or a group. Its `type` selects its fields.
 */
export type IdentityResponse =
  UserIdentityResponse | AgentIdentityResponse | ServiceAccountIdentityResponse | GroupIdentityResponse;
/**
 * One page of the identities and groups that the caller can read. To list the next page, pass next_cursor with the same query, and repeat until has_more is false.
 */
export type IdentityListResponse = {
  items: IdentityResponse[];
  limit: number;
  has_more: boolean;
  next_cursor: string | null;
};
