/**
 * The tables of the control database that Durablehooks owns: the directory
 * of environments (with the machine each was last listened to from, and
 * the member each is local to, if any), their
 * API keys, the operator log, the addresses operators
 * allowed to sign up, and the accounts they disabled; and each person's
 * saved views.
 *
 * The same database holds the sign-in system's tables (users, sessions,
 * organizations, members). Those are created and changed by that system and
 * are not declared here, so `drizzle-kit` never writes a migration for them:
 * see `authTables.ts` for the ones this package reads.
 *
 * Change this file, then run `bun run generate` in this package and commit
 * the new migration with it. Migrations are applied when the stack is
 * deployed, and only ever add.
 */
import { defineRelations } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const environments = sqliteTable(
  "environments",
  {
    /** `env_<ULID>`: also the name of the environment's Durable Object. */
    id: text("id").primaryKey(),
    /** The sign-in system's organization that owns the environment. */
    workspaceId: text("workspace_id").notNull(),
    /** What the environment is called in its ingest address. */
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    /** Milliseconds since the Unix epoch. */
    createdAt: integer("created_at").notNull(),
    /**
     * When an operator suspended it, in milliseconds since the Unix epoch;
     * `NULL` when it is not suspended. A copy, for the directory and for
     * tenants to see: the environment's object holds the truth and is
     * written first.
     */
    suspendedAt: integer("suspended_at"),
    /**
     * The name of the machine `dh listen` last connected from, as it sent
     * it; `NULL` when none ever has. Written with `machineConnectedAt`, in
     * one statement, each time the relay lets a listener in, and never
     * cleared: whether it is connected now is the object's to say.
     */
    machineName: text("machine_name"),
    /** When that machine connected, in milliseconds since the Unix epoch. */
    machineConnectedAt: integer("machine_connected_at"),
    /**
     * The sign-in system's user whose local environment this is; `NULL`
     * for one the workspace shares. Set when it is made, never changed.
     */
    localTo: text("local_to"),
  },
  (table) => [
    uniqueIndex("environments_slug").on(table.slug),
    index("environments_workspace_id").on(table.workspaceId),
    // One local environment per member per workspace. Not partial: SQLite
    // counts every `NULL` as distinct, so shared environments never meet
    // here, and an insert can name this index as its conflict target,
    // which Drizzle cannot write for a partial one.
    uniqueIndex("environments_local_to").on(table.workspaceId, table.localTo),
  ],
);

export const apiKeys = sqliteTable(
  "api_keys",
  {
    /** `key_<ULID>`. */
    id: text("id").primaryKey(),
    environmentId: text("environment_id").notNull(),
    name: text("name").notNull(),
    /** The start of the secret, shown to tell keys apart. */
    hint: text("hint").notNull(),
    /** SHA-256 of the secret, in hex. The secret itself is never stored. */
    secretHash: text("secret_hash").notNull(),
    /** Milliseconds since the Unix epoch. */
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
  },
  (table) => [
    uniqueIndex("api_keys_secret_hash").on(table.secretHash),
    index("api_keys_environment_id").on(table.environmentId),
    // The control plane's find: keys by the start of their hint.
    index("api_keys_hint").on(table.hint),
  ],
);

/**
 * The operator log: what operators did in the control plane. A row is
 * written before the action and updated once it ends, so it is never
 * missing; it names what was acted on and never holds a tenant's data.
 * Listed newest first by its primary key, whose ULID sorts by time; the
 * history of one thing (an environment, a person) by the index on its
 * target, which ends in the same key, so it pages in the same order.
 */
export const operatorLog = sqliteTable(
  "operator_log",
  {
    /** `opa_<ULID>`. */
    id: text("id").primaryKey(),
    /** Milliseconds since the Unix epoch. */
    at: integer("at").notNull(),
    /** Null only for a sign-in that did not succeed. */
    operatorUserId: text("operator_user_id"),
    operatorEmail: text("operator_email").notNull(),
    action: text("action").notNull(),
    targetKind: text("target_kind"),
    targetId: text("target_id"),
    /** What the target was called then, such as a deleted environment's slug. */
    targetLabel: text("target_label"),
    reason: text("reason"),
    /** `started`, `succeeded`, `failed` or `interrupted`. */
    outcome: text("outcome").notNull(),
    endedAt: integer("ended_at"),
  },
  (table) => [
    index("operator_log_target").on(table.targetKind, table.targetId, table.id),
  ],
);

/**
 * The addresses operators allowed to sign up, beside the deployment's own
 * list (`DURABLEHOOKS_SIGNUP_ALLOWLIST`), which is not stored. The sign-in
 * system reads it before it makes an account.
 */
export const signUpAllowlist = sqliteTable("sign_up_allowlist", {
  /** In lower case, as addresses are compared. */
  email: text("email").primaryKey(),
  /** Milliseconds since the Unix epoch. */
  addedAt: integer("added_at").notNull(),
  addedByUserId: text("added_by_user_id").notNull(),
  addedByEmail: text("added_by_email").notNull(),
});

/**
 * The accounts operators disabled. The sign-in system refuses a new session
 * to any account here; why it was disabled is in the operator log.
 */
export const disabledAccounts = sqliteTable("disabled_accounts", {
  /** The sign-in system's user identifier. */
  userId: text("user_id").primaryKey(),
  /** Milliseconds since the Unix epoch. */
  disabledAt: integer("disabled_at").notNull(),
  disabledByUserId: text("disabled_by_user_id").notNull(),
  disabledByEmail: text("disabled_by_email").notNull(),
});

/**
 * When each address was last sent a code and how many it was sent in the
 * hour being counted, so that none is sent more than one a minute or five
 * an hour however it is asked for (`AccountMails`). Never the code: the
 * sign-in system keeps that, encrypted, in its own `verification` table.
 */
export const codeMails = sqliteTable("code_mails", {
  /** In lower case, as addresses are compared. */
  address: text("address").primaryKey(),
  /** When the last one was sent, in milliseconds since the Unix epoch. */
  sentAt: integer("sent_at").notNull(),
  /** When the hour being counted began, in the same unit. */
  hourStartedAt: integer("hour_started_at").notNull(),
  /** How many were sent since then. */
  hourCount: integer("hour_count").notNull(),
});

/**
 * How many times a code was tried for each address in the hour being
 * counted, so that none is guessed at more than fifteen times an hour
 * however many codes it is sent (`CodeTries`). Counted for any address,
 * whether or not an account has it. Never the code tried.
 */
export const codeTries = sqliteTable("code_tries", {
  /** In lower case, as addresses are compared. */
  address: text("address").primaryKey(),
  /** When the hour being counted began, in milliseconds since the epoch. */
  hourStartedAt: integer("hour_started_at").notNull(),
  /** How many tries were counted since then, refused ones included. */
  hourCount: integer("hour_count").notNull(),
});

/**
 * How many invitations each address was mailed in the hour being counted,
 * so that none is mailed more than three an hour, from however many
 * workspaces and operators (`InvitationMails`). The same shape as
 * `code_mails`, and counted apart from it, so an invitation never holds
 * back the code that follows it.
 */
export const invitationMails = sqliteTable("invitation_mails", {
  /** In lower case, as addresses are compared. */
  address: text("address").primaryKey(),
  /** When the last one was mailed, in milliseconds since the Unix epoch. */
  sentAt: integer("sent_at").notNull(),
  /** When the hour being counted began, in the same unit. */
  hourStartedAt: integer("hour_started_at").notNull(),
  /** How many were mailed since then. */
  hourCount: integer("hour_count").notNull(),
});

/**
 * How often one client asked for something limited per client address in
 * the window being counted (`ClientLimits`), such as inviting someone to a
 * workspace. The key names the thing and the address. Never anything else
 * of the request.
 */
export const clientCounts = sqliteTable("client_counts", {
  /** What is counted and for whom, such as `invite:203.0.113.7`. */
  key: text("key").primaryKey(),
  /** When the window being counted began, in milliseconds since the epoch. */
  windowStartedAt: integer("window_started_at").notNull(),
  /** How many were asked for since then. */
  count: integer("count").notNull(),
});

/**
 * What the notifier has said of each thing its scheduled checks found, so
 * a finding still true is said again only after its cool-down, and one
 * that is over is said to be (docs/notices.md, "Not saying it twice"). One
 * row per finding's key (`storage:<environmentId>`, `canary`), written only
 * by the notifier. A row goes when its finding is over or forgotten, so
 * the table stays small.
 *
 * The errors the notifier hears from the other Workers are kept here too,
 * one row per signature (`error:<signature>`, check `errors`), with the
 * three columns the checks' rows leave empty: how many times it happened
 * since it was last said, when it last happened, and the error itself
 * (docs/notices.md, "Errors").
 */
export const noticeCooldowns = sqliteTable("notice_cooldowns", {
  /** The finding's key: what it is about. */
  key: text("key").primaryKey(),
  /** The check that found it, such as `storage`, or `errors`. */
  checkName: text("check_name").notNull(),
  /** When it was first said, in milliseconds since the Unix epoch. */
  firstAt: integer("first_at").notNull(),
  /** When it was last said. */
  lastAt: integer("last_at").notNull(),
  /** An error's: how many times it happened since it was last said. */
  pending: integer("pending").notNull().default(0),
  /** An error's: when it last happened. Null on a check's row. */
  seenAt: integer("seen_at"),
  /** An error's: the error first said, as JSON. Null on a check's row. */
  detail: text("detail"),
});

/**
 * The notifier's threads in Slack (`ThreadsD1.ts`): a row per key
 * (`person:<id>`, `finding:<key>`...), naming the thread's first message.
 * Several keys may name one message, and every row for it carries the
 * same notes. Forgotten 30 days after it was opened.
 */
export const noticeThreads = sqliteTable(
  "notice_threads",
  {
    key: text("key").primaryKey(),
    /** The first message's channel ID, as Slack gave it. */
    channel: text("channel").notNull(),
    /** The first message's `ts`, as Slack gave it. */
    ts: text("ts").notNull(),
    /** The first message as it was posted, before any note: its JSON. */
    message: text("message").notNull(),
    /** The lines its replies added to it, oldest first: a JSON array. */
    notes: text("notes").notNull().default("[]"),
    /** When the key was given this thread, in milliseconds since the epoch. */
    openedAt: integer("opened_at").notNull(),
  },
  (table) => [
    index("notice_threads_message").on(table.channel, table.ts),
    index("notice_threads_opened_at").on(table.openedAt),
  ],
);

/**
 * The Slack channels an operator chose for notices (`ChannelChoicesD1.ts`):
 * one row per revision, the latest one in force. Each channel by
 * its ID and name when chosen. Existing rows keep usage and alerts on
 * their original channels and have no deploy destination.
 */
export const noticeChannels = sqliteTable(
  "notice_channels",
  {
    /** All keys include the revision. The cutover migration reserves the old key. */
    key: text("key").primaryKey(),
    revision: integer("revision").notNull().default(1),
    growthId: text("growth_id").notNull(),
    growthName: text("growth_name").notNull(),
    alertsId: text("alerts_id"),
    alertsName: text("alerts_name"),
    usageId: text("usage_id"),
    usageName: text("usage_name"),
    deploysId: text("deploys_id"),
    deploysName: text("deploys_name"),
    /** When it was chosen, in milliseconds since the Unix epoch. */
    chosenAt: integer("chosen_at").notNull(),
    /** The address of the operator who chose it. */
    chosenBy: text("chosen_by").notNull(),
  },
  (table) => [uniqueIndex("notice_channels_revision").on(table.revision)],
);

/**
 * Saved views (`SavedViewRepositoryD1.ts`): a person's name for one of an
 * environment's lists as they narrowed it. Each is its owner's, in one
 * environment, and read only by both; listed oldest first by its primary
 * key, whose ULID sorts by time. Removed with their environment.
 */
export const savedViews = sqliteTable(
  "saved_views",
  {
    /** `view_<ULID>`. */
    id: text("id").primaryKey(),
    environmentId: text("environment_id").notNull(),
    /** The sign-in system's user, or `local` on a stack with sign-in off. */
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    /** `requests` or `deliveries`. */
    screen: text("screen").notNull(),
    /** What the list's address said, as a JSON object of strings. */
    search: text("search").notNull(),
    /** Milliseconds since the Unix epoch. */
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("saved_views_owner").on(table.environmentId, table.owner, table.id),
  ],
);

/**
 * Each workspace's plan (`WorkspacePlanRepositoryD1.ts`, docs/billing.md):
 * a row for a workspace on a plan other than Free, which a workspace with
 * none is on. Written by billing (a subscription) and by an operator who
 * grants one, through the same conditional write; read by the meter Worker for every batch
 * it records, by the workspaces in it, and by the API Worker.
 */
export const workspacePlans = sqliteTable("workspace_plans", {
  /** The sign-in system's organization. */
  workspaceId: text("workspace_id").primaryKey(),
  /** `free`, `pro` or `scale`, as `Plan.ts` names them. */
  plan: text("plan").notNull(),
  /** When the row last changed, in milliseconds since the Unix epoch. */
  updatedAt: integer("updated_at").notNull(),
  revision: integer("revision").notNull().default(0),
  details: text("details"),
  pending: integer("pending").notNull().default(0),
  checked: integer("checked").notNull().default(0),
  lease: integer("lease").notNull().default(0),
});

export const billingReceipts = sqliteTable(
  "billing_receipts",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    received: integer("received").notNull(),
    done: integer("done").notNull().default(0),
  },
  (t) => [index("billing_receipts_pending").on(t.done, t.received)],
);

export const relations = defineRelations({
  billingReceipts,
  environments,
  apiKeys,
  operatorLog,
  signUpAllowlist,
  disabledAccounts,
  codeMails,
  codeTries,
  invitationMails,
  clientCounts,
  noticeCooldowns,
  noticeThreads,
  noticeChannels,
  savedViews,
  workspacePlans,
});

/** Permanent fence against late writes after a closure. No identity or customer data. */
export const closedWorkspaces = sqliteTable("closed_workspaces", {
  workspaceId: text("workspace_id").primaryKey(),
  requestId: text("request_id").notNull(),
});
/** Removed only after the object is purged and final usage has reached the ledger. */
export const pendingPurges = sqliteTable("pending_purges", {
  environmentId: text("environment_id").primaryKey(),
  workspaceId: text("workspace_id").notNull(),
});

/** Operators approve a compatible closure protocol after verifying its Workers.
 * A fresh installation has no approval. Deployment never inserts one. */
export const closureReadiness = sqliteTable("closure_readiness", {
  protocol: text("protocol").primaryKey(),
  verifiedAt: text("verified_at").notNull(),
});

/** Public clients register exact callback addresses. No client credentials. */
export const mcpClients = sqliteTable(
  "mcp_clients",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    redirects: text("redirects").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [index("mcp_clients_expiry").on(t.expiresAt)],
);

/** One browser consent, one environment and one rotating token family.
 * Only digests of the code, access token and refresh credentials are kept. */
export const mcpGrants = sqliteTable(
  "mcp_grants",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull(),
    clientName: text("client_name").notNull(),
    userId: text("user_id").notNull(),
    sessionId: text("session_id").notNull(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.id, { onDelete: "cascade" }),
    scopes: text("scopes").notNull(),
    resource: text("resource").notNull(),
    redirect: text("redirect").notNull(),
    challenge: text("challenge").notNull(),
    expiresAt: integer("expires_at").notNull(),
    code: text("code"),
    codeExpiresAt: integer("code_expires_at").notNull(),
    access: text("access"),
    accessExpiresAt: integer("access_expires_at"),
    family: text("family"),
    refresh: text("refresh"),
  },
  (t) => [
    uniqueIndex("mcp_grants_code").on(t.code),
    uniqueIndex("mcp_grants_access").on(t.access),
    uniqueIndex("mcp_grants_family").on(t.family),
    index("mcp_grants_owner").on(t.userId),
    index("mcp_grants_environment").on(t.environmentId),
    index("mcp_grants_expiry").on(t.expiresAt),
  ],
);

/** Reviewable action and audit entry. Only the user, client, environment,
 * tool, state and times appear in Connected apps. */
export const mcpOperations = sqliteTable(
  "mcp_operations",
  {
    id: text("id").primaryKey(),
    grantId: text("grant_id").notNull(),
    userId: text("user_id").notNull(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.id, { onDelete: "cascade" }),
    clientName: text("client_name").notNull(),
    tool: text("tool").notNull(),
    state: text("state").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    sealed: text("sealed"),
    result: text("result"),
  },
  (t) => [
    index("mcp_operations_activity").on(t.userId, t.createdAt),
    index("mcp_operations_environment").on(t.environmentId),
    index("mcp_operations_expiry").on(t.expiresAt),
  ],
);
