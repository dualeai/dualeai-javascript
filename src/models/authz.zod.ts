// Auto-generated from JSON schemas
// ⚠️ Never edit manually
import { z } from "zod";
import { generatedClosedObjectSchema, generatedFormats, generatedJsonSchema } from "./runtime.js";
import { identityCanonicalActorSchema } from "./identity.zod.js";
import { tenantIdSchema } from "./tenant-id.zod.js";
/**
 * Authorization grants and the identifiers that describe access to resources.
 */
export const authzSchema = generatedJsonSchema.meta({
  title: "Authz",
  description: "Authorization grants and the identifiers that describe access to resources.",
});
/**
 * Group, user, or Agent Identity that a policy is bound to. Use a group, user, or agent prefix followed by one identifier. The value names one subject and accepts no wildcard pattern.
 */
export const authzAuthzBindingSubjectSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 3, "Enter at least 3 characters")
  .refine((value) => Array.from(value).length <= 300, "Use 300 characters or fewer")
  .refine(
    (value) => value === "" || new RegExp("^(group|user|agent):[A-Za-z0-9][A-Za-z0-9_-]*$", "u").test(value),
    "Use the same format as group:019f521c-f000-7000-8000-000000000101",
  )
  .meta({
    minLength: 3,
    maxLength: 300,
    description:
      "Group, user, or Agent Identity that a policy is bound to. Use a group, user, or agent prefix followed by one identifier. The value names one subject and accepts no wildcard pattern.",
    examples: [
      "group:019f521c-f000-7000-8000-000000000101",
      "user:019f521c-f000-7000-8000-000000000201",
      "agent:finance",
    ],
  });
/**
 * Action pattern covered by a grant. Use `*` for every action, a complete action such as `library:read`, or one trailing `*` for an action prefix such as `library:*`.
 */
export const authzAuthzGrantActionSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 1, "Enter a value")
  .refine((value) => Array.from(value).length <= 100, "Use 100 characters or fewer")
  .refine(
    (value) => value === "" || new RegExp("^(\\*|[A-Za-z0-9][A-Za-z0-9:_-]*\\*?)$", "u").test(value),
    "Use a valid format",
  )
  .meta({
    minLength: 1,
    maxLength: 100,
    description:
      "Action pattern covered by a grant. Use `*` for every action, a complete action such as `library:read`, or one trailing `*` for an action prefix such as `library:*`.",
  });
/**
 * Effect applied when a grant matches. A matching deny takes precedence over matching allows.
 */
export const authzAuthzGrantDecisionSchema = z
  .union([
    z.literal("allow").meta({
      title: "Allow",
      description: "Permits the action when the grant matches.",
    }),
    z.literal("deny").meta({
      title: "Deny",
      description: "Refuses the action when the grant matches.",
    }),
  ])
  .meta({
    description: "Effect applied when a grant matches. A matching deny takes precedence over matching allows.",
  });
/**
 * Identity or identity pattern that can receive a grant. It accepts every AuthzGrantSubject form. A grant to one user can also name that user by an identity-provider alias: `user:` followed by the alias. A wildcard pattern cannot use an alias.
 */
export const authzAuthzGrantTargetSubjectSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 1, "Enter a value")
  .refine((value) => Array.from(value).length <= 300, "Use 300 characters or fewer")
  .refine(
    (value) =>
      value === "" ||
      new RegExp("^(\\*|user:[A-Za-z0-9][A-Za-z0-9|_-]*|(user|agent):([A-Za-z0-9][A-Za-z0-9_-]*\\*?|\\*))$", "u").test(
        value,
      ),
    "Use a valid format",
  )
  .meta({
    minLength: 1,
    maxLength: 300,
    description:
      "Identity or identity pattern that can receive a grant. It accepts every AuthzGrantSubject form. A grant to one user can also name that user by an identity-provider alias: `user:` followed by the alias. A wildcard pattern cannot use an alias.",
  });
/**
 * Grant to apply to a resource, including its subject, action pattern, and effect.
 */
export const authzAuthzGrantInputSchema = generatedClosedObjectSchema({
  subject: authzAuthzGrantTargetSubjectSchema.meta({
    description:
      "Identity or identity pattern that receives the grant. To name one user, you can also use that user's identity-provider alias.",
  }),
  action: authzAuthzGrantActionSchema.meta({
    description: "Action or action prefix covered by the grant.",
  }),
  effect: authzAuthzGrantDecisionSchema.meta({
    description: "Whether matching access is allowed or denied. A matching deny takes precedence.",
  }),
}).meta({
  description: "Grant to apply to a resource, including its subject, action pattern, and effect.",
});
/**
 * Identity or identity pattern that a grant names, in canonical form. Use `*` for all identities, `{kind}:*` for every identity of one kind, or `{kind}:{identifier}` for one user or Agent Identity. To match an identifier prefix, end the identifier with a single trailing `*`. The value accepts no group subject and no identity-provider alias.
 */
export const authzAuthzGrantSubjectSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 1, "Enter a value")
  .refine((value) => Array.from(value).length <= 300, "Use 300 characters or fewer")
  .refine(
    (value) => value === "" || new RegExp("^(\\*|(user|agent):([A-Za-z0-9][A-Za-z0-9_-]*\\*?|\\*))$", "u").test(value),
    "Use a valid format",
  )
  .meta({
    minLength: 1,
    maxLength: 300,
    description:
      "Identity or identity pattern that a grant names, in canonical form. Use `*` for all identities, `{kind}:*` for every identity of one kind, or `{kind}:{identifier}` for one user or Agent Identity. To match an identifier prefix, end the identifier with a single trailing `*`. The value accepts no group subject and no identity-provider alias.",
  });
/**
 * Warning reported after a grant is created. The grant succeeded, and the warning blocks nothing: use it to review the grant's effect.
 */
export const authzAuthzGrantWarningSchema = z.literal("deny_covers_the_writer").meta({
  description:
    "Warning reported after a grant is created. The grant succeeded, and the warning blocks nothing: use it to review the grant's effect.",
});
/**
 * Result of creating a grant, including its identifier, creation time, and any non-blocking warnings.
 */
export const authzAuthzGrantWriteResponseSchema = generatedClosedObjectSchema({
  id: generatedFormats["uuid"].meta({
    format: "uuid",
    description: "Unique identifier assigned to the grant.",
  }),
  created_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when the grant was created.",
  }),
  warnings: z.array(authzAuthzGrantWarningSchema).meta({
    description:
      "Non-blocking warnings to review after the grant is created. The list is empty when no warning applies.",
  }),
}).meta({
  description: "Result of creating a grant, including its identifier, creation time, and any non-blocking warnings.",
});
/**
 * Lowercase name of an authorization group. Separate words with hyphens or underscores.
 */
export const authzAuthzGroupNameSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 1, "Enter a value")
  .refine((value) => Array.from(value).length <= 255, "Use 255 characters or fewer")
  .refine(
    (value) => value === "" || new RegExp("^[a-z0-9]+(?:[_-][a-z0-9]+)*$", "u").test(value),
    "Use the same format as team-developers",
  )
  .meta({
    minLength: 1,
    maxLength: 255,
    description: "Lowercase name of an authorization group. Separate words with hyphens or underscores.",
    examples: ["team-developers", "eng-oncall", "billing_admins"],
  });
/**
 * One action that a policy can grant, named in full. A pattern such as `library:*` belongs in a grant, not here.
 */
export const authzAuthzPermissionActionSchema = z
  .union([
    z.literal("agent:continue_task").meta({
      title: "Continue a Task",
      description:
        "Posts Tool Results into a running Task, or starts a continuation Task. A continuation Task inherits its parent Task's history and runs under the parent's Agent Identity. Each request answers with an event stream: posting Tool Results answers with the running Task's stream, and starting a continuation answers with the new Task's stream. Each stream needs `agent:read_task` on its Task. Starting a continuation also needs `agent:read_task` on its parent.",
    }),
    z.literal("agent:create").meta({
      title: "Create an Agent Identity",
      description:
        "Creates one Agent Identity in the tenant. An Agent Identity is the identity your application runs as.",
    }),
    z.literal("agent:create_task").meta({
      title: "Create a Task",
      description:
        "Starts a Task on an Agent Identity. The request answers with the new Task's event stream, so it also needs `agent:read_task` on that Task.",
    }),
    z.literal("agent:create_token").meta({
      title: "Create an agent API token",
      description: "Creates one API token for an Agent Identity.",
    }),
    z.literal("agent:delete").meta({
      title: "Delete an Agent Identity",
      description: "Deletes an Agent Identity, and recovers a deleted one.",
    }),
    z.literal("agent:deregister_process").meta({
      title: "Deregister an SDK process",
      description: "Reports that one SDK process is shutting down.",
    }),
    z.literal("agent:heartbeat").meta({
      title: "Send an SDK heartbeat",
      description: "Lets an SDK process keep its registered Tools available.",
    }),
    z.literal("agent:manage_tools").meta({
      title: "Assign Tool Sources to an Agent Identity",
      description: "Assigns and withdraws the Tool Sources that one Agent Identity can call.",
    }),
    z.literal("agent:mint_token").meta({
      title: "Get a platform token",
      description: "Exchanges an Agent Identity's API token for a platform token.",
    }),
    z.literal("agent:read").meta({
      title: "Read an Agent Identity",
      description:
        "Reads one Agent Identity, with the Tools assigned to it and its model cost. It also reads the outcomes and Effects of the Tool Calls that the Agent Identity's Tasks made, including calls to SDK Tools that another Agent Identity hosts. SDK Tools are Tools that your application runs. Each Effect count leads to the Tasks behind it: a Task appears only when you can also read it with `agent:read_task`, and the others appear only as a number. Reading its memory needs `agent:view_memory`.",
    }),
    z.literal("agent:read_task").meta({
      title: "Read a Task",
      description:
        "Reads a Task: its event stream, its result, and its Analytics records. An Executor is one part of a Task's work. Reading the memory that an Executor of the Task started with also needs `agent:view_memory`.",
    }),
    z.literal("agent:read_token").meta({
      title: "List agent API tokens",
      description: "Lists an Agent Identity's API tokens without their values.",
    }),
    z.literal("agent:register_tools").meta({
      title: "Register an SDK Tool catalog",
      description: "Registers the complete Tool catalog an SDK process offers for an Agent Identity.",
    }),
    z.literal("agent:revoke_token").meta({
      title: "Revoke an agent API token",
      description: "Revokes one API token of an Agent Identity.",
    }),
    z.literal("agent:stop_task").meta({
      title: "Stop a Task",
      description: "Requests a Stop of a Task and of the work started under it.",
    }),
    z.literal("agent:update").meta({
      title: "Update an Agent Identity",
      description: "Changes an Agent Identity's name or description.",
    }),
    z.literal("agent:view_memory").meta({
      title: "Read an Agent Identity's memory",
      description:
        "Reads what an Agent Identity learned from its Tasks: its current memory, and the memory that each Executor of its Tasks started with. Reading an Executor's starting memory also needs `agent:read_task` on that Task. Memory can hold personal data.",
    }),
    z.literal("audit:export_events").meta({
      title: "Export the audit log",
      description: "Streams the tenant's audit log as a JSONL or CSV attachment.",
    }),
    z.literal("audit:read_events").meta({
      title: "Read the audit log",
      description: "Queries the tenant's audit log with filters and pagination.",
    }),
    z.literal("audit:read_proof").meta({
      title: "Read an audit record proof",
      description: "Verifies one audit record's integrity and returns its proof.",
    }),
    z.literal("billing:deactivate_coupons").meta({
      title: "Deactivate coupon codes",
      description:
        "Deactivates one coupon code or a whole batch, so that no account can add it afterwards. A staff action: no tenant policy grants it.",
    }),
    z.literal("billing:generate_coupons").meta({
      title: "Generate coupon codes",
      description: "Generates a batch of coupon codes, shown once. A staff action: no tenant policy grants it.",
    }),
    z.literal("billing:read").meta({
      title: "Read billing",
      description: "Reads the tenant's balance, invoices, usage and fiscal identity.",
    }),
    z.literal("billing:read_coupons").meta({
      title: "Read coupon codes",
      description:
        "Lists coupon batches, the state of each code, and how many accounts added each batch's codes. A staff action: no tenant policy grants it.",
    }),
    z.literal("billing:read_legal_names").meta({
      title: "Read legal names",
      description:
        "Reads the legal name on the billing details of the tenants named. A staff action: no tenant policy grants it.",
    }),
    z.literal("billing:read_usage").meta({
      title: "Read usage across tenants",
      description:
        "Reads the usage and costs of every tenant or of the tenants named, deleted tenants included. A staff action: no tenant policy grants it.",
    }),
    z.literal("billing:write").meta({
      title: "Change billing",
      description:
        "Changes the tenant's fiscal identity and auto-recharge, opens checkout and billing portal sessions, and runs the company and VAT lookups that fill those forms.",
    }),
    z.literal("config:create_config").meta({
      title: "Create a configuration",
      description: "Creates one configuration item from data or a preset.",
    }),
    z.literal("config:delete_config").meta({
      title: "Delete a configuration",
      description: "Deletes one configuration item.",
    }),
    z.literal("config:read_config").meta({
      title: "Read configurations",
      description:
        "Reads configuration items, the preset catalog, and the LLM performance and model comparison of those configurations.",
    }),
    z.literal("config:update_config").meta({
      title: "Update a configuration",
      description:
        "Changes one configuration item's values and preset ownership. When you hold it on every configuration item, it also reads the outcomes and Effects of each MCP Connection's Tool Calls. It reads them as totals by Tool and for the Connection, for any period you choose and over time within that period. These totals count the calls of every Agent Identity, those that you cannot read included. They name no Agent Identity and lead to no Task.",
    }),
    z.literal("library:admin").meta({
      title: "Manage Library grants",
      description:
        "Reads, writes, and revokes the access grants on a Library's path. Every Library at that path shares these grants.",
    }),
    z.literal("library:delete").meta({
      title: "Delete Library content",
      description: "Deletes one document or one whole Library.",
    }),
    z.literal("library:read").meta({
      title: "Read a Library",
      description: "Reads a Library, its revisions, its documents and their previews.",
    }),
    z.literal("library:upload").meta({
      title: "Start a document upload",
      description: "Starts a document upload in a tenant and lists the supported upload formats.",
    }),
    z.literal("library:write").meta({
      title: "Write to a Library",
      description: "Creates a Library and its documents, changes metadata and tags, and restores trashed documents.",
    }),
    z.literal("profile:delete_group").meta({
      title: "Delete a group",
      description: "Deletes one tenant group.",
    }),
    z.literal("profile:delete_policy").meta({
      title: "Delete a policy",
      description: "Deletes one tenant policy.",
    }),
    z.literal("profile:delete_tenant").meta({
      title: "Delete the tenant",
      description: "Deletes the tenant.",
    }),
    z.literal("profile:manage_binding").meta({
      title: "Bind policies to subjects",
      description:
        "Binds and unbinds a policy on one subject: a group, a Human Identity, or an Agent Identity. Granted on one subject, this action delegates the bindings of that subject alone, whatever its kind.",
    }),
    z.literal("profile:manage_group").meta({
      title: "Manage groups",
      description: "Creates and renames groups, and adds and removes their members.",
    }),
    z.literal("profile:manage_member").meta({
      title: "Manage members",
      description: "Invites people into the tenant, removes members, and recovers a removed membership.",
    }),
    z.literal("profile:manage_policy").meta({
      title: "Manage policies",
      description: "Creates policies and replaces their action list.",
    }),
    z.literal("profile:manage_tenant").meta({
      title: "Manage the tenant",
      description: "Changes the tenant's own fields, and recovers a deleted tenant.",
    }),
    z.literal("profile:manage_tier").meta({
      title: "Manage supplied tiers",
      description: "Adds tenant members to, and removes them from, the capability tiers that Duale AI supplies.",
    }),
    z.literal("profile:read_agent").meta({
      title: "Read the agent directory",
      description: "Lists the Agent Identities in the tenant directory.",
    }),
    z.literal("profile:read_group").meta({
      title: "Read groups",
      description: "Reads one group and lists groups in the tenant directory.",
    }),
    z.literal("profile:read_member").meta({
      title: "Read members",
      description: "Reads one member's profile and lists members in the tenant directory.",
    }),
    z.literal("profile:read_policy").meta({
      title: "Read policies",
      description: "Reads one policy and lists the tenant's policies.",
    }),
    z.literal("profile:read_tenant_administrators").meta({
      title: "Read a tenant's administrators",
      description:
        "Reads the names and email addresses of one tenant's administrators. A staff action: no tenant policy grants it.",
    }),
    z.literal("profile:read_tenants").meta({
      title: "Read all tenants",
      description:
        "Lists every tenant, including a deleted tenant that can still be recovered, with its name and its creation and deletion dates. A staff action: no tenant policy grants it.",
    }),
    z.literal("tools:read_catalog").meta({
      title: "Read the Tool catalog",
      description: "Reads the tenant's observed Tool Sources and their retained catalogs.",
    }),
  ])
  .meta({
    description:
      "One action that a policy can grant, named in full. A pattern such as `library:*` belongs in a grant, not here.",
  });
/**
 * Lowercase name of an authorization policy. Separate words with hyphens or underscores.
 */
export const authzAuthzPolicyNameSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 1, "Enter a value")
  .refine((value) => Array.from(value).length <= 255, "Use 255 characters or fewer")
  .refine(
    (value) => value === "" || new RegExp("^[a-z0-9]+(?:[_-][a-z0-9]+)*$", "u").test(value),
    "Use the same format as team-admin",
  )
  .meta({
    minLength: 1,
    maxLength: 255,
    description: "Lowercase name of an authorization policy. Separate words with hyphens or underscores.",
    examples: ["team-admin", "tenant-viewer", "billing_readonly"],
  });
/**
 * Identifier of the resource covered by a grant. Treat the value as opaque. It cannot contain { or }.
 */
export const authzAuthzResourceIdSchema = z
  .string()
  .refine((value) => Array.from(value).length >= 1, "Enter a value")
  .refine((value) => Array.from(value).length <= 300, "Use 300 characters or fewer")
  .refine((value) => value === "" || new RegExp("^[^{}]*$", "u").test(value), "Use a valid format")
  .meta({
    minLength: 1,
    maxLength: 300,
    description: "Identifier of the resource covered by a grant. Treat the value as opaque. It cannot contain { or }.",
  });
/**
 * Resource category used in authorization checks, such as `library`.
 */
export const authzAuthzResourceTypeSchema = z
  .string()
  .refine((value) => new RegExp("^[a-z][a-z0-9_]*$", "u").test(value), "Use a valid format")
  .meta({
    description: "Resource category used in authorization checks, such as `library`.",
  });
/**
 * Grant currently associated with one resource. It identifies the tenant, resource, subject, action pattern, effect, creator, and creation time.
 */
export const authzAuthzResourceGrantSchema = generatedClosedObjectSchema({
  tenant_id: tenantIdSchema.meta({
    description: "Tenant that owns the resource and grant.",
  }),
  resource_type: authzAuthzResourceTypeSchema.meta({
    description: "Category of resource covered by the grant, such as `library`.",
  }),
  resource_id: authzAuthzResourceIdSchema.meta({
    description: "Identifier of the resource covered by the grant. Treat the value as opaque.",
  }),
  subject: authzAuthzGrantSubjectSchema.meta({
    description: "Canonical identity or identity pattern that receives the grant.",
  }),
  action: authzAuthzGrantActionSchema.meta({
    description: "Action or action prefix covered by the grant.",
  }),
  effect: authzAuthzGrantDecisionSchema.meta({
    description: "Whether matching access is allowed or denied. A matching deny takes precedence.",
  }),
  id: generatedFormats["uuid"].meta({
    format: "uuid",
    description: "Unique identifier of this grant.",
  }),
  created_by: identityCanonicalActorSchema.meta({
    description: "Canonical user or Agent Identity that created the grant.",
  }),
  created_at: generatedFormats["date-time"].meta({
    format: "date-time",
    description: "Time when the grant was created.",
  }),
}).meta({
  description:
    "Grant currently associated with one resource. It identifies the tenant, resource, subject, action pattern, effect, creator, and creation time.",
});
/**
 * Active grants associated with one resource.
 */
export const authzAuthzResourceGrantListResponseSchema = generatedClosedObjectSchema({
  grants: z.array(authzAuthzResourceGrantSchema).meta({
    description: "Active grants associated with the requested resource.",
  }),
}).meta({
  description: "Active grants associated with one resource.",
});
export default authzSchema;
