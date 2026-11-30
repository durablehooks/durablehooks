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
 * the operator calling. What an operator is shown is who the operators are
 * (the deployment's list, which Cloudflare's Secrets Store will not show
 * back, read-only, beside the account each address has), who may sign up,
 * the people with accounts, the directory, what each environment counted
 * (the usage ledger: counts by meter, never a webhook) and the operator
 * log. What an operator can change is who may sign up, people's sessions
 * and accounts, keys, and whether an environment is suspended or exists at
 * all; each change is in the operator log.
 *
 * **Never a tenant's webhooks.** This is the owner's decision, not a
 * default. Of an environment's data an operator sees only what the
 * Schemas below list: identifiers, times, a source's name, a delivery's
 * status, how many attempts, the last attempt's response status, duration
 * and kind of failure, and of a destination only the host of its URL. No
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
import { AllowedAddressNotFound } from "@durablehooks/tenancy/application/SignUpAllowlist";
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
  OperatorActionId,
  Reason,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { Person, PersonDetail } from "@durablehooks/tenancy/domain/Person";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Grain } from "@durablehooks/usage/domain/UsageRange";
import { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import { Context, Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  OpenApi,
} from "effect/http-api";
import { ServiceUnavailable, Unauthorized } from "./Api.ts";

/** The page size of the operator log when a caller does not ask for one. */
export const defaultLogPageSize = 50;

/** The page size of people and workspaces when a caller does not ask. */
export const defaultDirectoryPageSize = 50;

/** How many of an environment's newest deliveries an operator is shown. */
export const recentDeliveries = 20;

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
  until: Schema.DateTimeUtc,
  received: Schema.Int,
  delivered: Schema.Int,
  failed: Schema.Int,
  /** Attempts in the window that failed and are to be tried again. */
  retried: Schema.Int,
  /** Pending now, whenever they were created. */
  pending: Schema.Int,
  responseMillis: Schema.NullOr(
    Schema.Struct({ median: Schema.Int, p95: Schema.Int }),
  ),
  /** Busiest first. */
  sources: Schema.Array(OperatorSourceActivity),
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
  /** Newest first, at most `recentDeliveries`. */
  deliveries: Schema.Array(OperatorDelivery),
  presence: OperatorPresence,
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
  /** Every step of the window, oldest first, empty ones included. */
  series: Schema.Array(OperatorUsageStep),
  /** The newest reading of its database's size, whenever it was taken. */
  storage: Schema.NullOr(OperatorStorageReading),
  /** When the newest report it sent was sent. */
  lastReportAt: Schema.NullOr(Schema.DateTimeUtc),
  /** When its final report was sent, as it was deleted; `null` if it was not. */
  finalReportAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

/** The ledger has never heard of the environment. */
export class EnvironmentUsageNotFound extends Schema.TaggedError<EnvironmentUsageNotFound>()(
  "EnvironmentUsageNotFound",
  { environmentId: EnvironmentId },
) {}

/** The window usage covers when a caller does not ask. */
export const defaultUsageWindow: typeof UsageWindow.Type = "24h";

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

export class LogGroup extends HttpApiGroup.make("log")
  .add(
    HttpApiEndpoint.get("list", "/log", {
      query: {
        limit: Schema.optional(PageSize),
        before: Schema.optional(OperatorActionId),
      },
      success: OperatorLogPage,
      error: ServiceUnavailable,
    }).annotateMerge(
      summary("List what operators did, and their sign-ins, newest first"),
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

export class SignUpGroup extends HttpApiGroup.make("signUp")
  .add(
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
      success: AllowedAddress,
      error: unavailable,
    }).annotateMerge(summary("Let an address sign up")),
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
          "Show an environment: its record, keys, counts, newest deliveries and whether a machine is listening",
        description:
          "Never a webhook's body or headers, and of a destination only its URL's host.",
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
 * What every environment counted, read from the usage ledger. Under
 * `/v1/directory/usage`, which no public path is. Reads, so none is in the
 * operator log.
 */
export class UsageGroup extends HttpApiGroup.make("usage")
  .add(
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

// `middleware` covers only the groups added before it, so it comes last.
export class AdminApi extends HttpApi.make("durablehooks-admin")
  .add(OperatorGroup)
  .add(LogGroup)
  .add(SignUpGroup)
  .add(PeopleGroup)
  .add(DirectoryGroup)
  .add(UsageGroup)
  .middleware(OperatorAuthentication)
  .annotateMerge(
    OpenApi.annotations({ title: "Durablehooks control plane" }),
  ) {}
