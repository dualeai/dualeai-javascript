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
/**
 * An identity that can act: `user:{id}`, `agent:{id}`, or `service_account:{id}`.
 */
export const identityCanonicalActorSchema = z
  .string()
  .refine(
    (value) => new RegExp("^(user|agent|service_account):[A-Za-z0-9][A-Za-z0-9_-]*$", "u").test(value),
    "Use a valid format",
  )
  .meta({
    description: "An identity that can act: `user:{id}`, `agent:{id}`, or `service_account:{id}`.",
  });
/**
 * Who can act in a Tenant: users, Agent Identities, and service accounts, each written `{kind}:{id}`, as in `agent:finance`. A group never acts: it holds rights for its members.
 */
export const identitySchema = generatedJsonSchema.meta({
  title: "Identities",
  description:
    "Who can act in a Tenant: users, Agent Identities, and service accounts, each written `{kind}:{id}`, as in `agent:finance`. A group never acts: it holds rights for its members.",
});
/**
 * One live Agent Identity.
 */
export const identityAgentIdentityResponseSchema = generatedClosedObjectSchema({
  id: z.string().meta({
    description: "Stable public ID of the Agent Identity, as in `agent:{id}`.",
  }),
  type: z.literal("agent").meta({
    description: "Selects the fields of an Agent Identity entry.",
  }),
  display: z.string().meta({
    description: "Name of the Agent Identity.",
  }),
  description: generatedNullable(z.string()).meta({
    description: "Agent Identity description, or null when absent.",
  }),
  created_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "When the Agent Identity was created.",
  }),
}).meta({
  description: "One live Agent Identity.",
});
/**
 * Kind of identity that a group can contain.
 */
export const identityGroupMemberIdentityTypeSchema = z
  .union([
    z.literal("user").meta({
      title: "Users",
    }),
    z.literal("agent").meta({
      title: "Agent Identities",
    }),
    z.literal("service_account").meta({
      title: "Service accounts",
    }),
  ])
  .meta({
    description: "Kind of identity that a group can contain.",
  });
/**
 * Who manages the group's membership.
 */
export const identityGroupMembershipRuleSchema = z
  .union([
    z.literal("manual").meta({
      title: "Managed manually",
      description: "Members are added and removed one by one.",
    }),
    z.literal("all_tenant_members").meta({
      title: "All workspace members (automatic)",
      description: "Every member of the Tenant belongs to this group automatically.",
    }),
    z.literal("all_tenant_agents").meta({
      title: "All Agent Identities (automatic)",
      description:
        "Every Agent Identity of the Tenant belongs to this group automatically, with its supplied service account.",
    }),
  ])
  .meta({
    description: "Who manages the group's membership.",
  });
/**
 * Who supplies a group, a policy, or a service account.
 */
export const identityOriginSchema = z
  .union([
    z.literal("supplied").meta({
      title: "Supplied",
      description: "Duale AI supplies it.",
    }),
    z.literal("tenant").meta({
      title: "Workspace",
      description: "Created in the Tenant.",
    }),
  ])
  .meta({
    description: "Who supplies a group, a policy, or a service account.",
  });
/**
 * One group that applies to the Tenant. Its origin says who supplies it.
 */
export const identityGroupIdentityResponseSchema = generatedClosedObjectSchema({
  id: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .meta({
      minLength: 1,
      description: "Stable group ID, as in `group:{id}`. It stays the same when the group is renamed.",
    }),
  type: z.literal("group").meta({
    description: "Selects the fields of a group entry.",
  }),
  display: z.string().meta({
    description: "Current group name shown to people.",
  }),
  description: generatedNullable(z.string()).meta({
    description: "Group description, or null when absent.",
  }),
  created_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "When the group definition was created.",
  }),
  origin: identityOriginSchema.meta({
    description: "Who supplies the group.",
  }),
  membership_rule: identityGroupMembershipRuleSchema,
  allowed_identity_types: z
    .tuple([identityGroupMemberIdentityTypeSchema], identityGroupMemberIdentityTypeSchema)
    .refine((value) => new Set(value).size === value.length)
    .meta({
      description: "Identity kinds that can belong to this group.",
    }),
  authorization_resource: z
    .string()
    .refine((value) => Array.from(value).length >= 1, "Enter a value")
    .meta({
      minLength: 1,
      description:
        "Resource that a policy's resource pattern matches to grant actions on this group. Renaming the group changes it.",
    }),
}).meta({
  description: "One group that applies to the Tenant. Its origin says who supplies it.",
});
/**
 * Kind of an entry in the list of identities and groups.
 */
export const identityIdentityKindSchema = z
  .union([
    z.literal("agent").meta({
      title: "agent",
      description: "An Agent Identity: the identity that runs your Tasks.",
    }),
    z.literal("user").meta({
      title: "user",
      description: "A person.",
    }),
    z.literal("service_account").meta({
      title: "service account",
      description: "A service account: an identity that signs in with a service token.",
    }),
    z.literal("group").meta({
      title: "group",
      description: "A group: it holds policies for its members, and never acts.",
    }),
  ])
  .meta({
    description: "Kind of an entry in the list of identities and groups.",
  });
/**
 * Options for listing the identities and groups of a Tenant.
 */
export const identityIdentityListQuerySchema = generatedClosedObjectSchema({
  search: generatedOptional(
    z.string().meta({
      description: "Search text for the display name, ignoring case.",
    }),
  ),
  types: generatedOptional(
    z.string().meta({
      description: "Kinds to list, separated by commas. Leave it empty to select every kind.",
    }),
  ),
  limit: generatedOptional(
    z.number().int().gte(1).lte(100).meta({
      description: "Page size.",
      default: 50,
    }),
  ),
  cursor: generatedOptional(
    z.string().meta({
      description: "Opaque cursor returned as next_cursor by the previous page.",
    }),
  ),
  sort: generatedOptional(
    z.enum(["created_at", "display"]).meta({
      description: "Field that orders the results.",
      default: "created_at",
    }),
  ),
  order: generatedOptional(
    z.enum(["asc", "desc"]).meta({
      description: "Sort direction.",
      default: "asc",
    }),
  ),
  exclude: generatedOptional(
    z.string().meta({
      description: "Entries to omit from every page, as `{type}:{id}` values separated by commas.",
    }),
  ),
  member: generatedOptional(
    identityCanonicalActorSchema.meta({
      description: "Identity, as `{type}:{id}`. When set, only the groups that it belongs to are listed.",
    }),
  ),
}).meta({
  description: "Options for listing the identities and groups of a Tenant.",
});
/**
 * One live service account.
 */
export const identityServiceAccountIdentityResponseSchema = generatedClosedObjectSchema({
  id: z.string().meta({
    description: "Stable ID of the service account, as in `service_account:{id}`.",
  }),
  type: z.literal("service_account").meta({
    description: "Selects the fields of a service account entry.",
  }),
  display: z.string().meta({
    description: "Name of the service account.",
  }),
  description: generatedNullable(z.string()).meta({
    description: "Service account description, or null when absent.",
  }),
  created_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "When the service account was created.",
  }),
  origin: identityOriginSchema.meta({
    description:
      "Who supplies the service account. To change or delete a supplied one, change or delete the Agent Identity of the same ID.",
  }),
  last_used_at: generatedNullable(generatedFormats["date-time"]).meta({
    format: "date-time",
    description: "When one of its tokens last signed in, or null when none did.",
  }),
}).meta({
  description: "One live service account.",
});
/**
 * State of a user's membership in a Tenant.
 */
export const identityMemberStateSchema = z
  .union([
    z.literal("active").meta({
      title: "Active",
    }),
    z.literal("suspended").meta({
      title: "Suspended",
      description: "Removes the member's capabilities and keeps their assignments, so that the member can be restored.",
    }),
    z.literal("removed").meta({
      title: "Removed",
      description: "Ends the membership. Rejoining requires a new invitation.",
    }),
  ])
  .meta({
    description: "State of a user's membership in a Tenant.",
  });
/**
 * One user who is a member of the Tenant.
 */
export const identityUserIdentityResponseSchema = generatedClosedObjectSchema({
  id: z.string().meta({
    description: "Stable user ID, as in `user:{id}`. It differs from the user's ID at the identity provider.",
  }),
  type: z.literal("user").meta({
    description: "Selects the fields of a user entry.",
  }),
  display: z.string().meta({
    description: "Primary email or account label shown for this member.",
  }),
  created_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "When the user joined this Tenant.",
  }),
  state: identityMemberStateSchema,
}).meta({
  description: "One user who is a member of the Tenant.",
});
/**
 * One entry of the list: a user, an Agent Identity, a service account, or a group. Its `type` selects its fields.
 */
export const identityIdentityResponseSchema = z
  .discriminatedUnion("type", [
    identityUserIdentityResponseSchema,
    identityAgentIdentityResponseSchema,
    identityServiceAccountIdentityResponseSchema,
    identityGroupIdentityResponseSchema,
  ])
  .meta({
    description:
      "One entry of the list: a user, an Agent Identity, a service account, or a group. Its `type` selects its fields.",
  });
/**
 * One page of the identities and groups that the caller can read. To list the next page, pass next_cursor with the same query, and repeat until has_more is false.
 */
export const identityIdentityListResponseSchema = generatedClosedObjectSchema({
  items: z.array(identityIdentityResponseSchema).meta({
    description: "Entries on this page, in the requested order.",
  }),
  limit: z.number().int().meta({
    description: "Page size.",
  }),
  has_more: z.boolean().meta({
    description: "Whether another page exists.",
  }),
  next_cursor: generatedNullable(z.string()).meta({
    description:
      "Cursor for the next page. Pass it with the same tenant, requested types, member, search, exclusions, sort, and order. Null on the last page.",
  }),
}).meta({
  description:
    "One page of the identities and groups that the caller can read. To list the next page, pass next_cursor with the same query, and repeat until has_more is false.",
});
export default identitySchema;
