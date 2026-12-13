/**
 * The control plane's API: what an operator of the hosted service can ask,
 * across every tenant. The admin Worker serves it on its own origin, and
 * nothing else does.
 *
 * It is a separate `HttpApi` from `Api`, in its own module, so the public
 * API Worker never serves it, `dh` never derives a client for it, and the
 * public OpenAPI document never lists it. Its paths are under `/v1` on the
 * admin origin and are none of the public API's, so the public API and the
 * web Worker answer them as they answer any path they do not have.
 *
 * Every endpoint is behind `OperatorAuthentication`, which gives the handler
 * the operator calling, but one: how operators may sign in
 * (`OperatorSignInGroup`), which the sign-in screen reads before anyone has. What an operator is shown is who the operators are
 * (the deployment's list, which Cloudflare's Secrets Store will not show
 * back, read-only, beside the account each address has), who may sign up,
 * the people with accounts, the directory, what an operator pasted into
 * the find, what each environment counted (the usage ledger: counts by
 * meter, never a webhook), every tenant's usage at once (the Overview,
 * workspaces ranked or listed, one workspace's) and the operator log,
 * narrowed as asked. What an operator can change is who may sign up,
 * people's sessions and accounts, keys, and whether an environment is
 * suspended or exists at all; each change is in the operator log. An
 * operator is also shown the canary's report, if the deployment has one
 * (`CanaryGroup`): that is the canary's own account of the events it made
 * up and sent, not a tenant's data, and an operator can ask the canary to
 * send (a run), which is in the operator log too. And of the secrets key
 * (`SecretsKeyGroup`), the versions the environment Worker runs with, each
 * by its fingerprint, never a key, and re-encrypting every environment's
 * secrets under the sealing one, which is a change, so it is logged.
 * And of the Slack app notices are posted as (`SettingsGroup`), which
 * workspace it is in and the channels it can see, asked of Slack each
 * time, and which channels notices go to, which an operator chooses
 * there, logged.
 *
 * **Never a tenant's webhooks.** This is the owner's decision, not a
 * default. Of an environment's data an operator sees only what the
 * Schemas below list: identifiers, times, a source's name, a delivery's
 * status, how many attempts, the last attempt's response status, duration
 * and kind of failure, counts (by destination only by host), of a source
 * how it verifies (the scheme's name and mode) and whether it has a secret,
 * never the secret nor its last four, and of a
 * destination only the host of its URL, never its name. No
 * body, no header, no path or query of a URL (a chat webhook's URL carries
 * its secret in the path). The public API's types are not passed through:
 * the admin Worker builds these from them, so a field added there does not
 * appear here.
 */
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import {
  DeliveryStatus,
  DeliveryVia,
} from "@durablehooks/delivery/domain/Delivery";
import { OutcomeKind } from "@durablehooks/delivery/domain/Attempt";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Forbidden } from "@durablehooks/tenancy/application/Access";
import { ApiKeyNotFound } from "@durablehooks/tenancy/application/ApiKeys";
import { FindResult } from "@durablehooks/tenancy/application/Find";
import {
  maxPageSize,
  OperatorLogPage,
} from "@durablehooks/tenancy/application/OperatorLog";
import {
  OperatorAccount,
  PersonNotFound,
  PersonPage,
  SessionsEnded,
} from "@durablehooks/tenancy/application/People";
import { InvitedRecently } from "@durablehooks/tenancy/application/InvitationMails";
import { MailNotSent } from "@durablehooks/tenancy/application/Mailer";
import {
  AddressAllowed,
  AllowedAddressNotFound,
  MailOff,
} from "@durablehooks/tenancy/application/SignUpAllowlist";
import {
  EnvironmentNotFound,
  EnvironmentRecord,
  EnvironmentSlugMismatch,
  WorkspaceDetail,
  WorkspaceNotFound,
  WorkspacePage,
} from "@durablehooks/tenancy/application/TenantDirectory";
import {
  AllowedAddress,
  EmailAddress,
} from "@durablehooks/tenancy/domain/AllowedAddress";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import { OperatorAddress } from "@durablehooks/tenancy/domain/OperatorAddress";
import {
  ActionName,
  OperatorActionId,
  Outcome,
  Reason,
  TargetKind,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { Person, PersonDetail } from "@durablehooks/tenancy/domain/Person";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Grain } from "@durablehooks/usage/domain/UsageRange";
import { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import { Context, Effect, Schema, SchemaTransformation } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  OpenApi,
} from "effect/http-api";
import { BillingConflict } from "./Billing.ts";
import { ServiceUnavailable, Unauthorized } from "./Api.ts";
import {
  CanaryNotConfigured,
  CanaryReading,
  CanaryUnreadable,
} from "./CanaryReading.ts";
export { CanaryNotConfigured, CanaryReading, CanaryUnreadable };
import {
  CanaryCannotSend,
  CanaryEvent,
  CanaryEventId,
  CanaryEventNotFound,
  CanaryEventPage,
  CanaryRun,
  CanaryUnknownScenario,
  eventsQuery,
} from "./Canary.ts";

/** The page size of the operator log when a caller does not ask for one. */
export const defaultLogPageSize = 50;

/** The page size of people and workspaces when a caller does not ask. */
export const defaultDirectoryPageSize = 50;

/** The page size of an environment's deliveries when a caller does not ask. */
export const defaultDeliveryPageSize = 50;

/** The longest text the find reads: far more than anything it recognises. */
export const maxFindLength = 512;

/** The window an environment's counts cover when a caller does not ask. */
export const defaultWindow: typeof Window.Type = "24h";

/** A page size as it arrives in a query string. */
const PageSize = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: maxPageSize }),
);

/** Who the request being handled comes from: an operator, signed in. */
export class CurrentOperator extends Context.Service<
  CurrentOperator,
  Operator
>()("@durablehooks/api/CurrentOperator") {}

/**
 * Every endpoint of the control plane is behind this. It reads the session
 * cookie of the admin origin, and only that, and lets the request through
 * if the session's account has an operator's address. Signed out is 401;
 * signed in as anyone else is 403.
 */
export class OperatorAuthentication extends HttpApiMiddleware.Service<
  OperatorAuthentication,
  { provides: CurrentOperator }
>()("@durablehooks/api/OperatorAuthentication", {
  error: [
    Unauthorized,
    Forbidden.pipe(HttpApiSchema.status(403)),
    ServiceUnavailable,
  ],
}) {}

const summary = (text: string) => OpenApi.annotations({ summary: text });

/**
 * One of an environment's deliveries, as an operator may see it. Of where it
 * went, only the host: the path and query of a URL can be credentials.
 */
export class OperatorDelivery extends Schema.Class<OperatorDelivery>(
  "@durablehooks/api/OperatorDelivery",
)({
  id: DeliveryId,
  requestId: RequestId,
  /** The source its request came in on, or `null` for none. */
  source: Schema.NullOr(Schema.String),
  /** The host (and port) of the destination's URL; `null` if it has none. */
  destinationHost: Schema.NullOr(Schema.String),
  via: DeliveryVia,
  status: DeliveryStatus,
  createdAt: Schema.DateTimeUtc,
  completedAt: Schema.NullOr(Schema.DateTimeUtc),
  /**
   * When its next attempt may be made. For a pending delivery with
   * attempts behind it that is still ahead, it is waiting to be retried
   * then.
   */
  readyAt: Schema.DateTimeUtc,
  attemptCount: Schema.Int,
  /** The kind of the last attempt's outcome: the kind of failure, if any. */
  lastOutcome: Schema.NullOr(OutcomeKind),
  lastDurationMillis: Schema.NullOr(Schema.Int),
  /** The status the destination answered the last attempt with. */
  responseStatus: Schema.NullOr(Schema.Int),
}) {}

/** One page of an environment's deliveries, as an operator may see them. */
export const OperatorDeliveryPage = Schema.Struct({
  items: Schema.Array(OperatorDelivery),
  /** Pass as `before` for the next page. `null` on the last page. */
  next: Schema.NullOr(DeliveryId),
});
export type OperatorDeliveryPage = typeof OperatorDeliveryPage.Type;

/** One step of the window: what settled in it, and attempts retried. */
export const OperatorActivityStep = Schema.Struct({
  /** When the step starts. */
  at: Schema.DateTimeUtc,
  delivered: Schema.Int,
  failed: Schema.Int,
  retried: Schema.Int,
});

/**
 * What was delivered to one host over the window: every destination whose
 * URL has that host, together. Never a destination's name, which is the
 * tenant's, nor its URL's path or query.
 */
export const OperatorHostActivity = Schema.Struct({
  /**
   * The host (and port) of the destinations' URL; `null` for destinations
   * the environment's routing no longer has, whose URL is not known now.
   * It is the host each has in routing now: the object counts by
   * destination, so one pointed at another host since carries the counts
   * from before with it.
   */
  host: Schema.NullOr(Schema.String),
  delivered: Schema.Int,
  failed: Schema.Int,
  retried: Schema.Int,
});

/** What one source received and had delivered over the window. */
export const OperatorSourceActivity = Schema.Struct({
  source: Schema.NullOr(Schema.String),
  received: Schema.Int,
  delivered: Schema.Int,
  failed: Schema.Int,
  retried: Schema.Int,
});

/** An environment's counts over a window, without its destinations' names. */
export class OperatorActivity extends Schema.Class<OperatorActivity>(
  "@durablehooks/api/OperatorActivity",
)({
  window: Window,
  from: Schema.DateTimeUtc,
  /** The end of the newest step, which is still filling. */
  until: Schema.DateTimeUtc,
  /** The width of one step of `steps`, in milliseconds. */
  stepMillis: Schema.Int,
  received: Schema.Int,
  /** Requests received in the window of the same length before this one. */
  receivedBefore: Schema.Int,
  delivered: Schema.Int,
  failed: Schema.Int,
  /** Attempts in the window that failed and are to be tried again. */
  retried: Schema.Int,
  /** Pending now, whenever they were created. */
  pending: Schema.Int,
  responseMillis: Schema.NullOr(
    Schema.Struct({ median: Schema.Int, p95: Schema.Int }),
  ),
  /** Every step of the window, oldest first, empty ones included. */
  steps: Schema.Array(OperatorActivityStep),
  /** Busiest first. */
  sources: Schema.Array(OperatorSourceActivity),
  /** By host, most failures first, then most attempts retried. */
  destinations: Schema.Array(OperatorHostActivity),
}) {}

/** Whether a machine is listening through the relay: not which, nor whose. */
export class OperatorPresence extends Schema.Class<OperatorPresence>(
  "@durablehooks/api/OperatorPresence",
)({
  listening: Schema.Boolean,
  /** Heard from recently. `false` when nobody is listening. */
  online: Schema.Boolean,
  connectedAt: Schema.NullOr(Schema.DateTimeUtc),
  heardAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

/** One environment, as an operator sees it: the directory and its object. */
export class OperatorEnvironment extends Schema.Class<OperatorEnvironment>(
  "@durablehooks/api/OperatorEnvironment",
)({
  /**
   * Whether it is suspended, as its object says: the object enforces it,
   * so this is the truth. `record.environment.suspendedAt` is the
   * directory's copy, written after the object; it differs only when a
   * suspend or resume failed part-way, which running it again puts right.
   */
  suspended: Schema.Boolean,
  /** Since when it is suspended, as its object says; `null` when it is not. */
  suspendedAt: Schema.NullOr(Schema.DateTimeUtc),
  record: EnvironmentRecord,
  activity: OperatorActivity,
  presence: OperatorPresence,
}) {}

/**
 * How a source verifies, as an operator may see it: the scheme's name and
 * the mode, nothing of its settings. A source verified by a pattern written
 * out in the config file (a custom `hmac`) is named by the pattern alone:
 * its header's name and the rest are the tenant's configuration.
 */
export const OperatorSourceVerify = Schema.Struct({
  /** A preset's name (`stripe`), or the pattern's (`hmac`) when none. */
  scheme: Schema.String,
  /** The provider's own name (`Stripe`), or `null` for a pattern. */
  title: Schema.NullOr(Schema.String),
  /** The pattern: `hmac`, `token` or `basic`, and any added later. */
  pattern: Schema.String,
  /** `enforce` holds what fails; `report` delivers it anyway. */
  mode: Schema.Literals(["enforce", "report"]),
});
export type OperatorSourceVerify = typeof OperatorSourceVerify.Type;

/** The verdicts on a source's webhooks over the counted span. */
export const OperatorSourceCounts = Schema.Struct({
  /** Every webhook stored from it, whatever its verdict. */
  received: Schema.Int,
  verified: Schema.Int,
  /** Failed verification: held, or delivered anyway under `report`. */
  failed: Schema.Int,
  /** Of the failed, those held. */
  held: Schema.Int,
});

/**
 * One source of an environment and how its webhooks are verified, as an
 * operator may see it: **whether** a secret is set, never the secret, nor
 * its last four characters, nor who set it or when; never a check's steps,
 * which name a secret's last four and what the headers looked like; and
 * never the destinations routing sends it to, whose names are the tenant's.
 */
export class OperatorSource extends Schema.Class<OperatorSource>(
  "@durablehooks/api/OperatorSource",
)({
  /** The source's name, as in its ingest address. */
  name: Schema.String,
  /**
   * Whether routing names it. One it does not is here only because
   * webhooks came from it in the span.
   */
  inRouting: Schema.Boolean,
  /** How it verifies; `null` when it does not. */
  verify: Schema.NullOr(OperatorSourceVerify),
  /**
   * Whether it has a secret. A source that verifies with none fails every
   * webhook from it: under `enforce`, every one is held.
   */
  secretSet: Schema.Boolean,
  counts: OperatorSourceCounts,
  /**
   * How many of its webhooks are held now, whenever they arrived, up to
   * 100; `more` when there are more than that.
   */
  heldNow: Schema.Struct({ count: Schema.Int, more: Schema.Boolean }),
}) {}

/** An environment's sources and how each verifies, as an operator may see them. */
export class OperatorSources extends Schema.Class<OperatorSources>(
  "@durablehooks/api/OperatorSources",
)({
  /** The span `counts` cover: the last day, in whole hours. */
  from: Schema.DateTimeUtc,
  until: Schema.DateTimeUtc,
  /**
   * By name: every source routing names, and those a webhook came from in
   * the day up to fifty more, the busiest first.
   */
  sources: Schema.Array(OperatorSource),
  /** How many more a webhook came from in the day than are listed. */
  unlisted: Schema.Int.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(0)),
    Schema.withConstructorDefault(Effect.succeed(0)),
  ),
}) {}

/**
 * Counts by meter name (`requests`, `request_bytes`, `attempts`, …): a
 * meter with nothing counted is left out. Only counts: a usage report
 * carries nothing of a webhook.
 */
export const OperatorMeters = Schema.Record(Schema.String, Schema.Int);

/** One step of a series: an hour or a UTC day, by its start. */
export class OperatorUsageStep extends Schema.Class<OperatorUsageStep>(
  "@durablehooks/api/OperatorUsageStep",
)({
  start: Schema.DateTimeUtc,
  meters: OperatorMeters,
}) {}

/** A reading of an environment's database size. */
export class OperatorStorageReading extends Schema.Class<OperatorStorageReading>(
  "@durablehooks/api/OperatorStorageReading",
)({
  bytes: Schema.Int,
  readAt: Schema.DateTimeUtc,
}) {}

/**
 * One environment's usage over a window, from the ledger alone: minutes
 * behind the environment itself, and still there after it is deleted.
 */
export class OperatorEnvironmentUsage extends Schema.Class<OperatorEnvironmentUsage>(
  "@durablehooks/api/OperatorEnvironmentUsage",
)({
  environmentId: EnvironmentId,
  /** Whose usage it is; `null` when no workspace is known for it. */
  workspaceId: Schema.NullOr(WorkspaceId),
  window: UsageWindow,
  /** What a step of `series` is: an hour (`24h`) or a UTC day. */
  grain: Grain,
  /** The first moment in the window: the start of an hour or a day. */
  from: Schema.DateTimeUtc,
  /** The first moment after it. */
  until: Schema.DateTimeUtc,
  totals: OperatorMeters,
  /**
   * Its totals over the window just before this one, as long and at the
   * same grain: what `totals` moved from.
   */
  previousTotals: OperatorMeters,
  /** Every step of the window, oldest first, empty ones included. */
  series: Schema.Array(OperatorUsageStep),
  /** The newest reading of its database's size, whenever it was taken. */
  storage: Schema.NullOr(OperatorStorageReading),
  /** When the newest report it sent was sent. */
  lastReportAt: Schema.NullOr(Schema.DateTimeUtc),
  /** When its final report was sent, as it was deleted; `null` if it was not. */
  finalReportAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

/**
 * A workspace's usage over a window: its meters, summed over its
 * environments, and how many of them counted anything. With its name from
 * the directory, where the directory still has it.
 */
export class OperatorWorkspaceUsage extends Schema.Class<OperatorWorkspaceUsage>(
  "@durablehooks/api/OperatorWorkspaceUsage",
)({
  /**
   * `null` for the environments no workspace is known for, which are one
   * row: every environment of a stack with sign-in off, and any the
   * directory had no row for when it first reported.
   */
  workspaceId: Schema.NullOr(WorkspaceId),
  /**
   * The workspace's name in the directory; `null` when the directory no
   * longer has it (or for the row with no workspace).
   */
  name: Schema.NullOr(Schema.String),
  meters: OperatorMeters,
  /** How many of its environments counted anything in the window. */
  activeEnvironments: Schema.Int,
}) {}

/** Several workspaces' usage over one window. */
export class OperatorWorkspacesUsage extends Schema.Class<OperatorWorkspacesUsage>(
  "@durablehooks/api/OperatorWorkspacesUsage",
)({
  window: UsageWindow,
  grain: Grain,
  from: Schema.DateTimeUtc,
  until: Schema.DateTimeUtc,
  /**
   * Ranked: largest first by the meter, only those with any of it. Listed:
   * one for each identifier asked for, in that order, with no meters where
   * it counted nothing.
   */
  workspaces: Schema.Array(OperatorWorkspaceUsage),
}) {}

/** How many environments and workspaces counted anything in a window. */
export class OperatorActiveCounts extends Schema.Class<OperatorActiveCounts>(
  "@durablehooks/api/OperatorActiveCounts",
)({
  environments: Schema.Int,
  /** The environments with no workspace count as none. */
  workspaces: Schema.Int,
}) {}

/**
 * How large the directory is, now, from the control database: what the
 * ledger cannot say, since it hears only of environments that counted.
 */
export class OperatorDirectorySizes extends Schema.Class<OperatorDirectorySizes>(
  "@durablehooks/api/OperatorDirectorySizes",
)({
  workspaces: Schema.Int,
  /** Made at or after the window's `from`. */
  workspacesCreated: Schema.Int,
  people: Schema.Int,
  /** Accounts made at or after the window's `from`. */
  peopleCreated: Schema.Int,
  environments: Schema.Int,
  /** As the directory's copy says: the object's own word is the truth. */
  suspendedEnvironments: Schema.Int,
}) {}

/**
 * An environment's newest storage reading, with its name, slug and
 * workspace's name where the directory still has them.
 */
export class OperatorStorageEntry extends Schema.Class<OperatorStorageEntry>(
  "@durablehooks/api/OperatorStorageEntry",
)({
  environmentId: EnvironmentId,
  /** `null` when no workspace is known for it. */
  workspaceId: Schema.NullOr(WorkspaceId),
  /** `null` when the directory no longer has the environment. */
  name: Schema.NullOr(Schema.String),
  slug: Schema.NullOr(EnvironmentSlug),
  /** `null` when the directory no longer has the workspace. */
  workspaceName: Schema.NullOr(Schema.String),
  bytes: Schema.Int,
  readAt: Schema.DateTimeUtc,
}) {}

/** The environments holding the most, and what they are measured against. */
export class OperatorStorage extends Schema.Class<OperatorStorage>(
  "@durablehooks/api/OperatorStorage",
)({
  /** The most one environment's database may hold, in bytes. */
  limitBytes: Schema.Int,
  /** Largest first, at most `overviewStorage`. */
  largest: Schema.Array(OperatorStorageEntry),
}) {}

/**
 * A usage report that could not be recorded: that it failed, when, from
 * which environment if that could be read, and why. Not the report
 * itself, which adds nothing an operator could act on.
 */
export class OperatorDeadLetter extends Schema.Class<OperatorDeadLetter>(
  "@durablehooks/api/OperatorDeadLetter",
)({
  id: Schema.String,
  at: Schema.DateTimeUtc,
  environmentId: Schema.NullOr(EnvironmentId),
  reason: Schema.String,
}) {}

/** Reports that could not be recorded, ever: how many, and the newest. */
export class OperatorDeadLetters extends Schema.Class<OperatorDeadLetters>(
  "@durablehooks/api/OperatorDeadLetters",
)({
  /** All that are kept, whenever they came: not only in the window. */
  total: Schema.Int,
  /** Newest first, at most `overviewDeadLetters`. */
  recent: Schema.Array(OperatorDeadLetter),
}) {}

/** Aggregate only. Even a cohort of one carries no tenant identifier. */
const ReturnDay = Schema.Struct({ mature: Schema.Int, returned: Schema.Int });
export class OperatorGrowth extends Schema.Class<OperatorGrowth>(
  "@durablehooks/api/OperatorGrowth",
)({
  from: Schema.DateTimeUtc,
  asOf: Schema.DateTimeUtc,
  newWorkspaces: Schema.Int,
  received: Schema.Int,
  activated: Schema.Int,
  medianHours: Schema.NullOr(Schema.Number),
  recovered: Schema.Int,
  day7: ReturnDay,
  day30: ReturnDay,
  converted: Schema.Int,
  activePaid: Schema.Int,
  mrrCents: Schema.Int,
  exclusionsConfigured: Schema.Boolean,
  platformBillable: Schema.NullOr(Schema.Int),
}) {}

/**
 * Every tenant at once, over a window: the control plane's home. The
 * usage is the ledger's, minutes behind; the directory's sizes are the
 * control database's, as they are now.
 */
export class OperatorUsageOverview extends Schema.Class<OperatorUsageOverview>(
  "@durablehooks/api/OperatorUsageOverview",
)({
  window: UsageWindow,
  grain: Grain,
  from: Schema.DateTimeUtc,
  until: Schema.DateTimeUtc,
  /** Every tenant's totals over the window. */
  totals: OperatorMeters,
  /** The same over the window just before, as long and at the same grain. */
  previousTotals: OperatorMeters,
  /** Every step of the window, oldest first, empty ones included. */
  series: Schema.Array(OperatorUsageStep),
  active: OperatorActiveCounts,
  directory: OperatorDirectorySizes,
  /** The workspaces that received the most (`requests`), at most `overviewWorkspaces`. */
  busiest: Schema.Array(OperatorWorkspaceUsage),
  /** The workspaces with the most failed deliveries (`failed`), at most `overviewWorkspaces`. */
  failing: Schema.Array(OperatorWorkspaceUsage),
  storage: OperatorStorage,
  deadLetters: OperatorDeadLetters,
}) {}

/**
 * One of a workspace's environments over a window, as the ledger holds it:
 * deleted ones too, marked by `finalReportAt`.
 */
export class OperatorWorkspaceEnvironmentUsage extends Schema.Class<OperatorWorkspaceEnvironmentUsage>(
  "@durablehooks/api/OperatorWorkspaceEnvironmentUsage",
)({
  environmentId: EnvironmentId,
  /** `null` when the directory no longer has it: deleted. */
  name: Schema.NullOr(Schema.String),
  slug: Schema.NullOr(EnvironmentSlug),
  meters: OperatorMeters,
  storage: Schema.NullOr(OperatorStorageReading),
  lastReportAt: Schema.NullOr(Schema.DateTimeUtc),
  /** When its final report was sent, as it was deleted; `null` if it was not. */
  finalReportAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

/** One workspace's usage over a window, with each of its environments'. */
export const OperatorPlan = Schema.Struct({
  name: Schema.Literals(["free", "pro", "scale"]),
  source: Schema.Literals(["free", "subscription", "grant"]),
  status: Schema.String,
  until: Schema.NullOr(Schema.DateTimeUtc),
  graceUntil: Schema.NullOr(Schema.DateTimeUtc),
  checked: Schema.NullOr(Schema.DateTimeUtc),
  pending: Schema.Boolean,
  used: Schema.Int,
  allowance: Schema.Int,
});
export class OperatorWorkspaceUsageDetail extends Schema.Class<OperatorWorkspaceUsageDetail>(
  "@durablehooks/api/OperatorWorkspaceUsageDetail",
)({
  billing: Schema.optionalKey(OperatorPlan),
  workspaceId: WorkspaceId,
  /** `null` when the directory no longer has the workspace. */
  name: Schema.NullOr(Schema.String),
  window: UsageWindow,
  grain: Grain,
  from: Schema.DateTimeUtc,
  until: Schema.DateTimeUtc,
  totals: OperatorMeters,
  previousTotals: OperatorMeters,
  /** Every step of the window, oldest first, empty ones included. */
  series: Schema.Array(OperatorUsageStep),
  /** Every environment the ledger holds for it, by identifier. */
  environments: Schema.Array(OperatorWorkspaceEnvironmentUsage),
}) {}

/** The ledger has never heard of the environment. */
export class EnvironmentUsageNotFound extends Schema.TaggedError<EnvironmentUsageNotFound>()(
  "EnvironmentUsageNotFound",
  { environmentId: EnvironmentId },
) {}

/** Neither the ledger nor the directory has heard of the workspace. */
export class WorkspaceUsageNotFound extends Schema.TaggedError<WorkspaceUsageNotFound>()(
  "WorkspaceUsageNotFound",
  { workspaceId: WorkspaceId },
) {}

/** The window usage covers when a caller does not ask. */
export const defaultUsageWindow: typeof UsageWindow.Type = "24h";

/** How many workspaces the Overview ranks, by each of its two meters. */
export const overviewWorkspaces = 10;

/** How many of the environments holding the most the Overview shows. */
export const overviewStorage = 5;

/** How many of the newest reports that could not be recorded it shows. */
export const overviewDeadLetters = 5;

/** How many workspaces are ranked when a caller does not ask. */
export const defaultUsageRanking = 10;

/**
 * The most workspaces one read of workspaces' usage answers, ranked or
 * listed: the most a page of the directory's workspaces holds.
 */
export const maxUsageWorkspaces = maxPageSize;

/**
 * The query of workspaces' usage: ranked by a meter (`rank`, with an
 * optional `limit`), or for given workspaces (`ids`, comma-separated, in
 * the order they are wanted). Exactly one of `rank` and `ids`.
 */
export const WorkspacesUsageQuery = Schema.Struct({
  window: Schema.optional(UsageWindow),
  /** Any meter's name: `requests`, `failed`, or one added later. */
  rank: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ),
  limit: Schema.optional(
    Schema.FiniteFromString.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 1, maximum: maxUsageWorkspaces }),
    ),
  ),
  ids: Schema.optional(
    Schema.String.pipe(
      Schema.decodeTo(
        Schema.Array(WorkspaceId).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(maxUsageWorkspaces),
        ),
        SchemaTransformation.transform<ReadonlyArray<string>, string>({
          decode: (text) =>
            text
              .split(",")
              .map((id) => id.trim())
              .filter((id) => id !== ""),
          encode: (ids) => ids.join(","),
        }),
      ),
    ),
  ),
}).check(
  Schema.makeFilter((query) =>
    (query.rank === undefined) === (query.ids === undefined)
      ? "give exactly one of `rank` (a meter to rank by) and `ids` (the workspaces wanted)"
      : query.ids !== undefined && query.limit !== undefined
        ? "`limit` goes with `rank`; `ids` says how many"
        : undefined,
  ),
);
export type WorkspacesUsageQuery = typeof WorkspacesUsageQuery.Type;

/** What a change to an account needs: why. */
const Because = Schema.Struct({ reason: Reason });

/** Why, if the operator wants to say. */
const PerhapsBecause = Schema.Struct({ reason: Schema.optional(Reason) });

const unavailable = [ServiceUnavailable] as const;

export class OperatorGroup extends HttpApiGroup.make("operator")
  .add(
    HttpApiEndpoint.get("whoami", "/operator", {
      success: Operator,
    }).annotateMerge(summary("Say which operator is signed in")),
    HttpApiEndpoint.get("list", "/operators", {
      success: Schema.Array(OperatorAddress),
      error: unavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary:
          "List the operators: the addresses on the deployment's list, each with its account if one has been made",
        description:
          "The list is the DURABLEHOOKS_OPERATORS secret in the account's Secrets Store, which Cloudflare does not show back. It is shown here as the service reads it now, and is changed only in Cloudflare; a change applies within 30 seconds, with no deploy.",
      }),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Operator",
      description: "The operator calling, and who the operators are.",
    }),
  ) {}

/**
 * What narrows the log. A target is named by its kind and identifier
 * together, or not at all.
 */
export const LogQuery = Schema.Struct({
  limit: Schema.optional(PageSize),
  before: Schema.optional(OperatorActionId),
  /** One operator's address, matched without regard to case. */
  operator: Schema.optional(Schema.String),
  action: Schema.optional(ActionName),
  outcome: Schema.optional(Outcome),
  /** What kind of thing, such as `environment` or `user`: with `targetId`. */
  targetKind: Schema.optional(TargetKind),
  /** That thing's identifier: with `targetKind`. */
  targetId: Schema.optional(Schema.String),
}).check(
  Schema.makeFilter(
    (query) =>
      (query.targetKind === undefined) === (query.targetId === undefined),
    { expected: "targetKind and targetId together, or neither" },
  ),
);

export class LogGroup extends HttpApiGroup.make("log")
  .add(
    HttpApiEndpoint.get("list", "/log", {
      query: LogQuery,
      success: OperatorLogPage,
      error: ServiceUnavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary: "List what operators did, and their sign-ins, newest first",
        description:
          "Narrowed, if asked, to one operator, one action, one outcome, or one target (`targetKind` and `targetId` together): the history of an environment or a person. `before` pages through whatever it is narrowed to.",
      }),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Operator log",
      description:
        "Every action taken in the control plane, written before it was done.",
    }),
  ) {}

/**
 * Whether this deployment mails the addresses an operator lets sign up:
 * it sends mail, and knows where the dashboard is. Off, letting an
 * address sign up sends nothing, and there is no mail to send again.
 *
 * And whether its sign-up is open to anyone (`DURABLEHOOKS_SIGNUP_OPEN`),
 * which only a deploy changes. An answer without it, from an admin Worker
 * deployed before it was said, reads as closed, as that deployment was.
 */
export class SignUpMailing extends Schema.Class<SignUpMailing>(
  "@durablehooks/api/SignUpMailing",
)({
  mail: Schema.Boolean,
  open: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
}) {}

export class SignUpGroup extends HttpApiGroup.make("signUp")
  .add(
    HttpApiEndpoint.get("mailing", "/sign-up/mail", {
      success: SignUpMailing,
    }).annotateMerge(
      summary(
        "Say whether letting an address sign up mails it, and so whether its mail can be sent again, and whether sign-up is open to anyone",
      ),
    ),
    HttpApiEndpoint.get("list", "/sign-up/addresses", {
      success: Schema.Array(AllowedAddress),
      error: unavailable,
    }).annotateMerge(
      summary(
        "List the addresses that may sign up: the deployment's, which only a deploy changes, and those operators added",
      ),
    ),
    HttpApiEndpoint.post("allow", "/sign-up/addresses", {
      payload: Schema.Struct({
        email: EmailAddress,
        reason: Schema.optional(Reason),
      }),
      success: AddressAllowed,
      error: unavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary: "Let an address sign up",
        description:
          "On a deployment that sends mail, an address no operator had added yet is also mailed a link to sign up: `mail` says whether it was `sent`, `held` (the address had its invitation mails for the hour) or `failed`. The address is allowed either way. `null` when no mail was due.",
      }),
    ),
    HttpApiEndpoint.post("inviteAgain", "/sign-up/addresses/invite", {
      payload: Schema.Struct({
        email: EmailAddress,
        reason: Schema.optional(Reason),
      }),
      success: HttpApiSchema.NoContent,
      error: [
        AllowedAddressNotFound.pipe(HttpApiSchema.status(404)),
        MailOff.pipe(HttpApiSchema.status(404)),
        InvitedRecently.pipe(HttpApiSchema.status(429)),
        MailNotSent.pipe(HttpApiSchema.status(503)),
        ...unavailable,
      ],
    }).annotateMerge(
      OpenApi.annotations({
        summary: "Mail an allowed address again that it may sign up",
        description:
          "In the operator log as `sign-up.invite-again`. At most three invitation mails go to one address an hour, however they are sent: past that it is `InvitedRecently`. Only on a deployment that sends mail.",
      }),
    ),
    HttpApiEndpoint.post("disallow", "/sign-up/addresses/remove", {
      payload: Schema.Struct({
        email: EmailAddress,
        reason: Schema.optional(Reason),
      }),
      success: HttpApiSchema.NoContent,
      error: [
        AllowedAddressNotFound.pipe(HttpApiSchema.status(404)),
        ...unavailable,
      ],
    }).annotateMerge(
      OpenApi.annotations({
        summary: "Stop an address an operator added from signing up",
        description:
          "It stops new sign-ups only: an account already made with the address is untouched. To stop that person, disable their account. An address on the deployment's list cannot be removed here.",
      }),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Sign-up",
      description: "Who may create an account.",
    }),
  ) {}

export class PeopleGroup extends HttpApiGroup.make("people")
  .add(
    HttpApiEndpoint.get("list", "/people", {
      query: {
        limit: Schema.optional(PageSize),
        before: Schema.optional(UserId),
        /** A fragment of the address, matched without regard to case. */
        email: Schema.optional(Schema.String),
      },
      success: PersonPage,
      error: unavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary: "List people with accounts, newest first",
        description:
          "Last active is when the newest session was last brought up to date, which the sign-in system does at most once a day.",
      }),
    ),
    HttpApiEndpoint.get("get", "/people/:userId", {
      params: { userId: UserId },
      success: PersonDetail,
      error: [PersonNotFound.pipe(HttpApiSchema.status(404)), ...unavailable],
    }).annotateMerge(
      summary("Show a person, their workspaces and their sessions"),
    ),
    HttpApiEndpoint.post("endSessions", "/people/:userId/end-sessions", {
      params: { userId: UserId },
      payload: PerhapsBecause,
      success: SessionsEnded,
      error: [PersonNotFound.pipe(HttpApiSchema.status(404)), ...unavailable],
    }).annotateMerge(
      summary("Sign a person out everywhere; they can sign in again"),
    ),
    HttpApiEndpoint.post("disable", "/people/:userId/disable", {
      params: { userId: UserId },
      payload: Because,
      success: Person,
      error: [
        PersonNotFound.pipe(HttpApiSchema.status(404)),
        OperatorAccount.pipe(HttpApiSchema.status(409)),
        ...unavailable,
      ],
    }).annotateMerge(
      OpenApi.annotations({
        summary: "Disable an account and sign it out everywhere",
        description:
          "The account cannot sign in until it is enabled. Its API keys are untouched: keys belong to environments, not people, and work until revoked. An operator's account cannot be disabled here.",
      }),
    ),
    HttpApiEndpoint.post("enable", "/people/:userId/enable", {
      params: { userId: UserId },
      payload: Because,
      success: Person,
      error: [PersonNotFound.pipe(HttpApiSchema.status(404)), ...unavailable],
    }).annotateMerge(summary("Let a disabled account sign in again")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "People",
      description: "Accounts, across every tenant.",
    }),
  ) {}

export class DirectoryGroup extends HttpApiGroup.make("directory")
  .add(
    HttpApiEndpoint.get("find", "/directory/find", {
      query: {
        /** Whatever was pasted: an identifier, an address, a fragment. */
        q: Schema.String.check(Schema.isMaxLength(maxFindLength)),
      },
      success: FindResult,
      error: unavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary:
          "Find a person, a workspace or an environment by whatever was pasted",
        description:
          "An environment's or a key's identifier, a key's hint, an ingest URL or path, or a slug answers that environment; any other text a few people by address and workspaces by name, and the sign-in system's identifier of either. An API key's secret is never looked up: it is answered with no hits, and `reading` says so.",
      }),
    ),
    HttpApiEndpoint.get("workspaces", "/directory/workspaces", {
      query: {
        limit: Schema.optional(PageSize),
        before: Schema.optional(WorkspaceId),
        /** A fragment of the name, matched without regard to case. */
        name: Schema.optional(Schema.String),
      },
      success: WorkspacePage,
      error: unavailable,
    }).annotateMerge(summary("List every workspace, newest first")),
    HttpApiEndpoint.get("workspace", "/directory/workspaces/:workspaceId", {
      params: { workspaceId: WorkspaceId },
      success: WorkspaceDetail,
      error: [
        WorkspaceNotFound.pipe(HttpApiSchema.status(404)),
        ...unavailable,
      ],
    }).annotateMerge(
      summary("Show a workspace, its members and its environments"),
    ),
    HttpApiEndpoint.get(
      "environment",
      "/directory/environments/:environmentId",
      {
        params: { environmentId: EnvironmentId },
        query: { window: Schema.optional(Window) },
        success: OperatorEnvironment,
        error: [
          EnvironmentNotFound.pipe(HttpApiSchema.status(404)),
          ...unavailable,
        ],
      },
    ).annotateMerge(
      OpenApi.annotations({
        summary:
          "Show an environment: its record, keys, counts and whether a machine is listening",
        description:
          "Never a webhook's body or headers, and of a destination only its URL's host.",
      }),
    ),
    HttpApiEndpoint.get(
      "environmentDeliveries",
      "/directory/environments/:environmentId/deliveries",
      {
        params: { environmentId: EnvironmentId },
        query: {
          status: Schema.optional(DeliveryStatus),
          limit: Schema.optional(PageSize),
          before: Schema.optional(DeliveryId),
        },
        success: OperatorDeliveryPage,
        error: [
          EnvironmentNotFound.pipe(HttpApiSchema.status(404)),
          ...unavailable,
        ],
      },
    ).annotateMerge(
      OpenApi.annotations({
        summary:
          "List an environment's deliveries, newest first, optionally only those in one state",
        description:
          "Of a destination only its URL's host; never a webhook's body or headers. `before` is the last delivery of the page before.",
      }),
    ),
    HttpApiEndpoint.get(
      "environmentSources",
      "/directory/environments/:environmentId/sources",
      {
        params: { environmentId: EnvironmentId },
        success: OperatorSources,
        error: [
          EnvironmentNotFound.pipe(HttpApiSchema.status(404)),
          ...unavailable,
        ],
      },
    ).annotateMerge(
      OpenApi.annotations({
        summary:
          "List an environment's sources: how each verifies, in which mode, whether it has a secret, and its verdicts over the last day",
        description:
          "Whether a secret is set, never the secret nor its last four; never a check's steps, a header or a body; never a destination's name.",
      }),
    ),
    HttpApiEndpoint.post(
      "suspendEnvironment",
      "/directory/environments/:environmentId/suspend",
      {
        params: { environmentId: EnvironmentId },
        payload: Because,
        success: OperatorEnvironment,
        error: [
          EnvironmentNotFound.pipe(HttpApiSchema.status(404)),
          ...unavailable,
        ],
      },
    ).annotateMerge(
      OpenApi.annotations({
        summary: "Suspend an environment: it accepts and sends nothing",
        description:
          "Webhooks to its address are answered 403 and not stored, and nothing is sent, to a destination or to a machine listening. Its tenants can still read it and apply routing. Suspending one already suspended keeps the time it was first suspended.",
      }),
    ),
    HttpApiEndpoint.post(
      "resumeEnvironment",
      "/directory/environments/:environmentId/resume",
      {
        params: { environmentId: EnvironmentId },
        payload: Because,
        success: OperatorEnvironment,
        error: [
          EnvironmentNotFound.pipe(HttpApiSchema.status(404)),
          ...unavailable,
        ],
      },
    ).annotateMerge(
      OpenApi.annotations({
        summary: "Resume a suspended environment",
        description:
          "It accepts webhooks again, and what was pending is sent. A delivery for a machine that is more than an hour old is failed, as it would have been.",
      }),
    ),
    HttpApiEndpoint.post(
      "deleteEnvironment",
      "/directory/environments/:environmentId/delete",
      {
        params: { environmentId: EnvironmentId },
        payload: Schema.Struct({
          /**
           * The environment's slug, as a check that it is the one meant.
           * Required while its record exists.
           */
          slug: Schema.optional(EnvironmentSlug),
          reason: Reason,
        }),
        success: HttpApiSchema.NoContent,
        error: [
          EnvironmentSlugMismatch.pipe(HttpApiSchema.status(409)),
          ...unavailable,
        ],
      },
    ).annotateMerge(
      OpenApi.annotations({
        summary: "Delete an environment and all of its webhook data, for good",
        description:
          "Its keys and its record go first, so the API and ingest no longer know it, then everything its object holds. Refused with 409 unless `slug` is the environment's. An environment whose record is already gone is purged again and the answer is 204, so a delete that stopped part-way is finished by sending it again; without a record there is no slug to check, and none is needed.",
      }),
    ),
    HttpApiEndpoint.post("revokeKey", "/directory/keys/:keyId/revoke", {
      params: { keyId: ApiKeyId },
      payload: Because,
      success: ApiKey,
      error: [ApiKeyNotFound.pipe(HttpApiSchema.status(404)), ...unavailable],
    }).annotateMerge(summary("Revoke any API key, at once and for good")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Directory",
      description: "Workspaces, environments and keys, across every tenant.",
    }),
  ) {}

/**
 * What an operator asks a run for: the canary's own `CanaryRunRequest`,
 * narrowed to scenario names that are not empty. The canary's contract
 * only grows and the canary decodes it too, so the narrowing is the admin
 * API's: an empty name could not be recorded as a run's target in the
 * operator log, and is refused as a 400 before anything is recorded or
 * the canary is asked. What it decodes to is a `CanaryRunRequest`.
 */
export const OperatorCanaryRunRequest = Schema.Struct({
  scenarios: Schema.optional(Schema.Array(Schema.NonEmptyString)),
});

/**
 * The canary's report and events, and runs. The admin Worker asks the
 * canary each time, with the token it was deployed with, and passes on
 * what it says: the browser never reaches the canary. The reads are not in
 * the operator log, as no read is; a run is, as everything an operator
 * does is. Its payload is the canary's own with no empty scenario name
 * (`OperatorCanaryRunRequest`), its answer is the canary's own
 * (`CanaryRun`), and so are its refusals: a scenario it does not have
 * (400), and a run it could send nothing of, in its own sentence (503).
 */
export class CanaryGroup extends HttpApiGroup.make("canary")
  .add(
    HttpApiEndpoint.get("report", "/canary", {
      success: CanaryReading,
      error: [CanaryUnreadable],
    }).annotateMerge(
      OpenApi.annotations({
        summary: "Show how the canary's scenarios stand over the last 24 hours",
        description:
          "The canary is a customer of this deployment that checks what happened to every event it sent. `report` is null when the deployment has none.",
      }),
    ),
    HttpApiEndpoint.get("events", "/canary/events", {
      query: eventsQuery,
      success: CanaryEventPage,
      error: [CanaryNotConfigured, CanaryUnreadable],
    }).annotateMerge(summary("List the events the canary sent, newest first")),
    HttpApiEndpoint.get("event", "/canary/events/:eventId", {
      params: { eventId: CanaryEventId },
      success: CanaryEvent,
      error: [CanaryEventNotFound, CanaryNotConfigured, CanaryUnreadable],
    }).annotateMerge(
      summary(
        "Show one of the canary's events: what it expected, what arrived, and what the service says",
      ),
    ),
    HttpApiEndpoint.post("run", "/canary/runs", {
      payload: OperatorCanaryRunRequest,
      success: CanaryRun,
      error: [
        CanaryNotConfigured,
        CanaryUnreadable,
        CanaryUnknownScenario,
        CanaryCannotSend,
        ...unavailable,
      ],
    }).annotateMerge(
      OpenApi.annotations({
        summary:
          "Ask the canary to send one event of each scenario named, now: of every scenario when none is",
        description:
          "Recorded in the operator log, with the scenarios asked for, before the canary is asked; no reason is asked for, as a run only sends webhooks into the canary's own environment. Each event sent is checked as every event is, and shows in the report and the events from now on. 502 `unsupported` is a canary too old to be asked; 502 `unreachable` or `unreadable` leaves unknown whether anything was sent.",
      }),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Canary",
      description:
        "A customer of this deployment that knows what it sent, and says whether the service did right.",
    }),
  ) {}

/**
 * What every environment counted, read from the usage ledger. Under
 * `/v1/directory/usage`, which no public path is. Reads, so none is in the
 * operator log.
 */
export class UsageGroup extends HttpApiGroup.make("usage")
  .add(
    HttpApiEndpoint.post(
      "grant",
      "/directory/usage/workspaces/:workspaceId/grant",
      {
        params: { workspaceId: WorkspaceId },
        payload: Schema.Struct({
          plan: Schema.Literals(["pro", "scale", "free"]),
          days: Schema.Int.check(
            Schema.isBetween({ minimum: 1, maximum: 365 }),
          ),
          reason: Reason,
        }),
        success: Schema.Struct({ updated: Schema.Boolean }),
        error: [
          ...unavailable,
          BillingConflict,
          WorkspaceUsageNotFound.pipe(HttpApiSchema.status(404)),
        ],
      },
    ).annotateMerge(
      OpenApi.annotations({
        summary: "Grant a temporary plan or revoke a grant, with a reason",
      }),
    ),
    HttpApiEndpoint.get("growth", "/directory/usage/growth", {
      success: OperatorGrowth,
      error: [...unavailable, CanaryUnreadable],
    }),
    HttpApiEndpoint.get("overview", "/directory/usage/overview", {
      query: { window: Schema.optional(UsageWindow) },
      success: OperatorUsageOverview,
      error: unavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary:
          "Show every tenant at once over a window: totals and how they moved, a series, who is active, the directory's sizes, the busiest and most failing workspaces, the largest environments and reports that could not be recorded",
        description:
          "Usage is the ledger's, minutes behind; the directory's sizes are as they are now. If any part cannot be read the whole answer is 503. Counts by meter name, and nothing of a webhook.",
      }),
    ),
    HttpApiEndpoint.get("workspaces", "/directory/usage/workspaces", {
      query: WorkspacesUsageQuery,
      success: OperatorWorkspacesUsage,
      error: unavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary:
          "Show workspaces' usage over a window: ranked by a meter, or for given workspaces",
        description:
          "Give `rank` (any meter's name) and optionally `limit`, or `ids` (comma-separated). Ranked, the environments with no workspace are one row with a null id. Listed, one row per id, in that order, with no meters for one that counted nothing.",
      }),
    ),
    HttpApiEndpoint.get(
      "workspace",
      "/directory/usage/workspaces/:workspaceId",
      {
        params: { workspaceId: WorkspaceId },
        query: { window: Schema.optional(UsageWindow) },
        success: OperatorWorkspaceUsageDetail,
        error: [
          WorkspaceUsageNotFound.pipe(HttpApiSchema.status(404)),
          ...unavailable,
        ],
      },
    ).annotateMerge(
      OpenApi.annotations({
        summary:
          "Show a workspace's usage over a window: its totals and how they moved, a series, and each of its environments",
        description:
          "Every environment the ledger holds for it, deleted ones too. 404 only when neither the ledger nor the directory knows the workspace; one with no usage yet answers no meters.",
      }),
    ),
    HttpApiEndpoint.get(
      "environment",
      "/directory/usage/environments/:environmentId",
      {
        params: { environmentId: EnvironmentId },
        query: { window: Schema.optional(UsageWindow) },
        success: OperatorEnvironmentUsage,
        error: [
          EnvironmentUsageNotFound.pipe(HttpApiSchema.status(404)),
          ...unavailable,
        ],
      },
    ).annotateMerge(
      OpenApi.annotations({
        summary:
          "Show an environment's usage over a window: its totals, a series, its storage and its reports",
        description:
          "From the usage ledger, minutes behind the environment, so a deleted environment's usage is still answered. 404 only for an environment the ledger has never heard of. Counts by meter name, and nothing of a webhook.",
      }),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Usage",
      description: "What environments counted, from the usage ledger.",
    }),
  ) {}

/** A version of the secrets key the environment Worker binds. */
export class OperatorKeyInUse extends Schema.Class<OperatorKeyInUse>(
  "@durablehooks/api/OperatorKeyInUse",
)({
  version: Schema.Int,
  /**
   * 16 hexadecimal characters that name the key without showing it, as
   * `bun run bootstrap:key` prints them for the offline copy. `null` when
   * the Worker could not read that key just now.
   */
  fingerprint: Schema.NullOr(Schema.String),
}) {}

/** What one environment's object said it runs with. */
export const OperatorKeysAnswered = Schema.TaggedStruct("Answered", {
  environmentId: EnvironmentId,
  /** The version new secrets are encrypted with. */
  sealing: Schema.Int,
  /** Every version bound, oldest first. */
  keys: Schema.Array(OperatorKeyInUse),
});

/** The directory has no environment: nothing to ask yet. */
export const OperatorNoEnvironment = Schema.TaggedStruct("NoEnvironment", {});

/**
 * Why an environment could not be asked: its object did not answer, a key
 * it needed could not be read, or its storage failed.
 */
export const OperatorNotAskedReason = Schema.Literals([
  "unreachable",
  "key-unavailable",
  "storage",
]);

/** Environments were asked, and none answered. */
export const OperatorKeysUnanswered = Schema.TaggedStruct("Unanswered", {
  asked: Schema.Int,
  /** Why the last one asked did not answer. */
  reason: OperatorNotAskedReason,
});

/** The secrets keys the service runs with, as read through one environment. */
export class OperatorSecretsKeys extends Schema.Class<OperatorSecretsKeys>(
  "@durablehooks/api/OperatorSecretsKeys",
)({
  /** How many environments the directory has: what a walk asks. */
  environments: Schema.Int,
  reading: Schema.Union([
    OperatorKeysAnswered,
    OperatorNoEnvironment,
    OperatorKeysUnanswered,
  ]),
}) {}

/** What one page of re-encrypting did. Counts and identifiers only. */
export class OperatorResealPage extends Schema.Class<OperatorResealPage>(
  "@durablehooks/api/OperatorResealPage",
)({
  /** Environments asked, a deleted one included: it holds nothing. */
  asked: Schema.Int,
  /** Secrets now under the sealing version that were not. */
  resealed: Schema.Int,
  /** Environments with secrets that did not decrypt, left as they were. */
  unreadable: Schema.Array(
    Schema.Struct({ environmentId: EnvironmentId, count: Schema.Int }),
  ),
  /** Environments that could not be asked, and why. */
  notAsked: Schema.Array(
    Schema.Struct({
      environmentId: EnvironmentId,
      reason: OperatorNotAskedReason,
    }),
  ),
  /** Pass as `after` for the next page. `null` on the last page. */
  next: Schema.NullOr(EnvironmentId),
}) {}

/**
 * The secrets key (docs/signatures.md, "The secrets key's life"). Under
 * `/v1/secrets-key`, which no public path is.
 */
export class SecretsKeyGroup extends HttpApiGroup.make("secretsKey")
  .add(
    HttpApiEndpoint.get("keys", "/secrets-key", {
      success: OperatorSecretsKeys,
      error: unavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary:
          "Show the versions of the secrets key the environment Worker runs with, each by its fingerprint",
        description:
          "Read through the first of the directory's environments whose object answers; the same fingerprint as the offline copy's is the same key. Never a key. A directory with no environment, or none answering, is said in `reading`, not refused. Not logged.",
      }),
    ),
    HttpApiEndpoint.post("reseal", "/secrets-key/reseal", {
      payload: Schema.Struct({
        /** The `next` of the page before; none to start. */
        after: Schema.optional(EnvironmentId),
        reason: Reason,
      }),
      success: OperatorResealPage,
      error: unavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary:
          "Re-encrypt the secrets of the next page of environments under the sealing version",
        description:
          "A page of environments in the order of their identifiers, after `after`: each re-encrypts what it holds under another version. Harmless to repeat. An environment that holds secrets that did not decrypt, or could not be asked, is listed, never a failure. Each page is logged as `secrets-key.reseal`.",
      }),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Secrets key",
      description:
        "The keys every environment's secrets are encrypted under: never a key, only versions and fingerprints.",
    }),
  ) {}

/** A Slack channel's ID: `C…`, or `G…` for an old private channel. */
export const OperatorSlackChannelId = Schema.String.check(
  Schema.isPattern(/^[CG][A-Z0-9]{8,}$/, {
    message: "Expected a Slack channel's ID, such as C0123456789",
  }),
);

/**
 * Why Slack could not be asked: it did not answer, or failed
 * (`unreachable`: asking again later may work), or refused (`refused`: the
 * token is revoked or wrong, or the app lacks a scope, such as
 * `missing_scope` from an app installed before it had the read scopes,
 * which reinstalling it puts right). `code` is Slack's own error code, or
 * what happened in words; never the token.
 */
export const OperatorSlackProblem = Schema.Struct({
  kind: Schema.Literals(["unreachable", "refused"]),
  code: Schema.String,
});

/**
 * The Slack app as the admin Worker found it just now: no token on this
 * deployment (`NotSet`: run the bootstrap with the bot token), the
 * workspace and bot its token is (`Connected`, from Slack's `auth.test`),
 * or why Slack could not say (`Failed`).
 */
export const OperatorSlackApp = Schema.Union([
  Schema.TaggedStruct("NotSet", {}),
  Schema.TaggedStruct("Connected", {
    /** The workspace's name. */
    team: Schema.String,
    teamId: Schema.String,
    /** The workspace's address, if Slack gave it. */
    url: Schema.NullOr(Schema.String),
    /** The bot user's name. */
    bot: Schema.String,
    botId: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("Failed", { problem: OperatorSlackProblem }),
]);

/** A channel the app can see. */
export class OperatorSlackChannel extends Schema.Class<OperatorSlackChannel>(
  "@durablehooks/api/OperatorSlackChannel",
)({
  id: Schema.String,
  /** Its name, without `#`. */
  name: Schema.String,
  private: Schema.Boolean,
  /** Whether the app is in it: only then can it be chosen. */
  member: Schema.Boolean,
}) {}

/**
 * The channels the app can see, public and private, not archived, by
 * name (`Listed`; `complete` is false when there were more than the
 * thousand read), why they could not be listed (`Failed`), or none asked
 * for, with no token (`NotAsked`).
 */
export const OperatorSlackChannels = Schema.Union([
  Schema.TaggedStruct("Listed", {
    channels: Schema.Array(OperatorSlackChannel),
    complete: Schema.Boolean,
  }),
  Schema.TaggedStruct("Failed", { problem: OperatorSlackProblem }),
  Schema.TaggedStruct("NotAsked", {}),
]);

/** A channel as it was chosen: its ID and its name then. */
export const OperatorChosenChannel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
});

export const OperatorSlackDestination = Schema.Literals([
  "growth",
  "alerts",
  "usage",
  "deploys",
]);

/** The channels notices go to, and who chose them when. */
export class OperatorSlackChoice extends Schema.Class<OperatorSlackChoice>(
  "@durablehooks/api/OperatorSlackChoice",
)({
  revision: Schema.Int,
  /** Default channel, including operator activity. */
  growth: OperatorChosenChannel,
  /** Checks that found something, and errors; null: the growth channel. */
  alerts: Schema.NullOr(OperatorChosenChannel),
  /** Sign-ups, workspaces, milestones and the digest default to growth. */
  usage: Schema.NullOr(OperatorChosenChannel),
  /** Deploys are off until a destination is chosen. */
  deploys: Schema.NullOr(OperatorChosenChannel),
  chosenAt: Schema.DateTimeUtc,
  /** The address of the operator who chose them. */
  chosenBy: Schema.String,
}) {}

/**
 * Slack, as the Settings screen shows it: the app, the channels it can
 * see, and the choice, `null` until one is made: nothing is posted until
 * then.
 */
export class OperatorSlackSettings extends Schema.Class<OperatorSlackSettings>(
  "@durablehooks/api/OperatorSlackSettings",
)({
  app: OperatorSlackApp,
  channels: OperatorSlackChannels,
  choice: Schema.NullOr(OperatorSlackChoice),
}) {}

/** A full replacement of the revision shown to the operator. */
export const OperatorSlackChoiceRequest = Schema.Struct({
  /** Zero until the first save. */
  expectedRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  growth: OperatorSlackChannelId,
  /** Null for alerts to go to the growth channel. */
  alerts: Schema.NullOr(OperatorSlackChannelId),
  usage: Schema.NullOr(OperatorSlackChannelId),
  deploys: Schema.NullOr(OperatorSlackChannelId),
  reason: Reason,
});

/** A different operator has already saved a newer choice. */
export class SlackChannelsChanged extends Schema.TaggedError<SlackChannelsChanged>()(
  "SlackChannelsChanged",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The deployment has no Slack app's token: nothing can be chosen. */
export class SlackNotSet extends Schema.TaggedError<SlackNotSet>()(
  "SlackNotSet",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** Slack could not be asked for the channels, so none was chosen. */
export class SlackUnreachable extends Schema.TaggedError<SlackUnreachable>()(
  "SlackUnreachable",
  {
    problem: OperatorSlackProblem,
    message: Schema.String,
  },
  { httpApiStatus: 502 },
) {}

/**
 * A channel asked for cannot be chosen, and nothing was: Slack does not
 * list it (it does not exist, is archived, or is private without the app
 * in it: `not-found`), or the app is not in it (`not-a-member`: invite the
 * app there first). `message` says each in a sentence.
 */
export class SlackChannelRefused extends Schema.TaggedError<SlackChannelRefused>()(
  "SlackChannelRefused",
  {
    refusals: Schema.Array(
      Schema.Struct({
        channel: OperatorSlackDestination,
        id: Schema.String,
        reason: Schema.Literals(["not-found", "not-a-member"]),
        /** Its name, when Slack listed it. */
        name: Schema.NullOr(Schema.String),
      }),
    ),
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {}

/**
 * The deployment's settings an operator changes here. Under
 * `/v1/settings`, which no public path is.
 */
export class SettingsGroup extends HttpApiGroup.make("settings")
  .add(
    HttpApiEndpoint.get("slack", "/settings/slack", {
      success: OperatorSlackSettings,
      error: unavailable,
    }).annotateMerge(
      OpenApi.annotations({
        summary:
          "Show the Slack app notices are posted as, the channels it can see, and the channels chosen",
        description:
          "Slack is asked each time, with the app's token, which never leaves the Worker. A Slack that cannot be asked is said in `app` and `channels`, not refused. `choice` is null until channels are chosen: nothing is posted to Slack until then. Not logged.",
      }),
    ),
    HttpApiEndpoint.put("chooseSlack", "/settings/slack", {
      payload: OperatorSlackChoiceRequest,
      success: OperatorSlackChoice,
      error: [
        SlackNotSet,
        SlackUnreachable,
        SlackChannelRefused,
        SlackChannelsChanged,
        ...unavailable,
      ],
    }).annotateMerge(
      OpenApi.annotations({
        summary: "Choose the Slack channels notices are posted to",
        description:
          "A stale revision is refused (409). Turning off Deploys alone preserves all other saved destinations without rechecking membership. Every other save requires Slack to list each selected channel and confirm app membership (400 on refusal). The operator log records the change as `slack.channels`. The notifier uses the new choice within 30 seconds and attempts to confirm it in Default. A Slack delivery failure does not undo the save.",
      }),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Settings",
      description:
        "The deployment's own settings that operators change here: where notices go in Slack.",
    }),
  ) {}

/**
 * How operators may sign in to the control plane: whether a passkey can,
 * as the API Worker says of the deployment (`SignInMethods`). Mail is not
 * here: the control plane offers no code and no reset.
 */
export class OperatorSignInMethods extends Schema.Class<OperatorSignInMethods>(
  "@durablehooks/api/OperatorSignInMethods",
)({
  passkeys: Schema.Boolean,
}) {}

/**
 * The one group read with no credential: it is added after
 * `OperatorAuthentication`, which covers only the groups before it.
 */
export class OperatorSignInGroup extends HttpApiGroup.make("operatorSignIn")
  .add(
    HttpApiEndpoint.get("methods", "/operator-sign-in", {
      success: OperatorSignInMethods,
      error: unavailable,
    }).annotateMerge(
      summary("Say how operators may sign in here, with no credential"),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Operators' sign-in",
      description: "How operators sign in here. Needs no credential.",
    }),
  ) {}

// `middleware` covers only the groups added before it, so it comes after
// them all, and before the one group that needs no operator.
export class AdminApi extends HttpApi.make("durablehooks-admin")
  .add(OperatorGroup)
  .add(LogGroup)
  .add(SignUpGroup)
  .add(PeopleGroup)
  .add(DirectoryGroup)
  .add(UsageGroup)
  .add(CanaryGroup)
  .add(SecretsKeyGroup)
  .add(SettingsGroup)
  .middleware(OperatorAuthentication)
  .add(OperatorSignInGroup)
  .annotateMerge(
    OpenApi.annotations({ title: "Durablehooks control plane" }),
  ) {}
