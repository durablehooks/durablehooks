/**
 * The management API: everything a client can ask of Durablehooks, in one
 * definition. The API Worker serves it, the CLI calls it through a client
 * derived from it, and its OpenAPI document comes from it too. A capability
 * that is not here does not exist for clients.
 */
import { NothingToAlert } from "@durablehooks/alerts/application/NothingToAlert";
import { Channel } from "@durablehooks/alerts/domain/AlertSettings";
import { InvalidWebhookUrl } from "@durablehooks/alerts/domain/WebhookUrl";
import { Activity } from "@durablehooks/delivery/application/Activity";
import { AttemptDetail } from "@durablehooks/delivery/application/AttemptDetail";
import { AttemptNotFound } from "@durablehooks/delivery/application/AttemptNotFound";
import { DeliveryCount } from "@durablehooks/delivery/application/DeliveryCount";
import { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import { DeliveryNotFound } from "@durablehooks/delivery/application/DeliveryNotFound";
import { DeliveryPage } from "@durablehooks/delivery/application/DeliveryPage";
import { maxPageSize } from "@durablehooks/delivery/application/PageSize";
import {
  ReplayDeliveriesQuery,
  ReplayedBatch,
} from "@durablehooks/delivery/application/ReplayedBatch";
import { EnvironmentPaused } from "@durablehooks/delivery/application/EnvironmentPaused";
import { IssueNotFound } from "@durablehooks/delivery/application/IssueNotFound";
import {
  IssueFilter,
  IssuePage,
} from "@durablehooks/delivery/application/IssuePage";
import { RequestHeld } from "@durablehooks/delivery/application/RequestHeld";
import {
  DeliveryReplayExpectation,
  DeliveryReplayPlan,
  ReplayPlan,
  RequestExpectation,
} from "@durablehooks/delivery/application/ReplayConditions";
import { DestinationMoved } from "@durablehooks/delivery/application/DestinationMoved";
import { ReplayStale } from "@durablehooks/delivery/application/ReplayStale";
import { RequestUnverified } from "@durablehooks/delivery/application/RequestUnverified";
import { DeliverySending } from "@durablehooks/delivery/application/DeliverySending";
import { DeliverySettled } from "@durablehooks/delivery/application/DeliverySettled";
import { PayloadTooLarge } from "@durablehooks/delivery/application/Requests";
import { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { RequestOrigin } from "@durablehooks/delivery/domain/RequestOrigin";
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import {
  Delivery,
  DeliveryStatus,
} from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Issue } from "@durablehooks/delivery/domain/Issue";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { VerificationFilter } from "@durablehooks/delivery/domain/Verification";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DestinationExists } from "@durablehooks/routing/application/DestinationExists";
import { DestinationNotFound } from "@durablehooks/routing/application/DestinationNotFound";
import { RoutingAhead } from "@durablehooks/routing/application/RoutingAhead";
import { InvalidDestination } from "@durablehooks/routing/application/InvalidDestination";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { SecretUnreadable } from "@durablehooks/signatures/application/Cipher";
import { InvalidVerify } from "@durablehooks/signatures/application/InvalidVerify";
import { TestEventRefused } from "@durablehooks/signatures/application/TestEventRefused";
import { SecretNotFound } from "@durablehooks/signatures/application/SecretNotFound";
import { TooManySecrets } from "@durablehooks/signatures/application/TooManySecrets";
import { InvalidSecret } from "@durablehooks/signatures/domain/Pattern";
import { KeepPreviousSeconds } from "@durablehooks/signatures/domain/Rolling";
import { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { Forbidden } from "@durablehooks/tenancy/application/Access";
import {
  ApiKeyNotFound,
  IssuedApiKey,
} from "@durablehooks/tenancy/application/ApiKeys";
import {
  AddressNotConfirmed,
  AlreadyMember,
  InvitationNotFound,
  InvitationNotPending,
} from "@durablehooks/tenancy/application/Invitations";
import { InvitedRecently } from "@durablehooks/tenancy/application/InvitationMails";
import {
  AddressNotInvitable,
  InvitedMeanwhile,
} from "@durablehooks/tenancy/application/InvitationRepository";
import { MailOff } from "@durablehooks/tenancy/application/SignUpAllowlist";
import { EmailAddress } from "@durablehooks/tenancy/domain/AllowedAddress";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import {
  AcceptedInvitation,
  InvitationId,
  PendingInvitation,
  ReceivedInvitation,
  SentInvitation,
} from "@durablehooks/tenancy/domain/Invitation";
import { Member } from "@durablehooks/tenancy/domain/Member";
import { Principal } from "@durablehooks/tenancy/domain/Principal";
import {
  InvalidSavedView,
  SavedView,
  SavedViewId,
  SavedViewNotFound,
  SavedViewScreen,
  SavedViewSearch,
  TooManySavedViews,
} from "@durablehooks/tenancy/domain/SavedView";
import {
  DisplayName,
  Workspace,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { WorkspaceRole } from "@durablehooks/tenancy/domain/WorkspaceRole";
import { Context, Effect, Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  OpenApi,
} from "effect/http-api";
import {
  CheckAgainPayload,
  RequestCheck,
  RequestChecks,
} from "./CheckAgain.ts";
import { Presence } from "./Presence.ts";
import { SourcesOverview } from "./Sources.ts";
import { CheckedAppliedRouting } from "./SourcesVerify.ts";
import { SourceExists } from "@durablehooks/routing/application/SourceExists";
import {
  Approval,
  Intent,
  OAuthApp,
  Catalogue,
  ConnectionResult,
  Setup,
  SetupError,
} from "./Providers.ts";
import { ConnectBody, InvalidConnection } from "./Connections.ts";
import { TestEventPayload, TestEventReceived } from "./TestEvents.ts";
import { Timeline } from "./Timeline.ts";
import { AlertsChange, AlertsView, MailNotOffered } from "./Alerts.ts";
import { Paid } from "@durablehooks/billing/domain/Paid";
import {
  BillingLink,
  BillingConflict,
  PlanLimitReached,
  WorkspaceUsage,
} from "./Billing.ts";
import { InvalidField } from "./RequestFields.ts";
import { InvalidSearch } from "./RequestSearch.ts";
import { RequestDetail, RequestListPage } from "./Verdicts.ts";

/** The page size when a client does not ask for one. */
export const defaultPageSize = 50;

/** A page size as it arrives in a query string. */
const PageSize = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: maxPageSize }),
);

/** A moment as it arrives in a query string: ISO 8601, in UTC. */
const Since = Schema.DateTimeUtcFromString;

/** The window an overview covers when a client does not ask for one. */
export const defaultWindow: Window = "24h";

/**
 * The environment's data could not be reached or read right now. Nothing is
 * wrong with the request: sending it again later may succeed.
 */
export class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()(
  "ServiceUnavailable",
  { message: Schema.String },
  { httpApiStatus: 503 },
) {}

/**
 * The request carries no credentials, or ones that are not valid: no
 * session, an unknown or revoked API key.
 */
export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}

/**
 * One client, by its address, asked for this more often than it may: at
 * most so many a minute. Not the sign-in system's own limit, which answers
 * 429 in its own words, but the same idea for an endpoint of ours.
 */
export class TooManyRequests extends Schema.TaggedError<TooManyRequests>()(
  "TooManyRequests",
  { message: Schema.String },
  { httpApiStatus: 429 },
) {}

/** Who the request being handled comes from. */
export class CurrentPrincipal extends Context.Service<
  CurrentPrincipal,
  Principal
>()("@durablehooks/api/CurrentPrincipal") {}

/**
 * Every endpoint is behind this. It reads the request's credentials, a
 * bearer token or a session cookie, and gives the handler the principal they
 * stand for. A stack running with sign-in off lets every request through as
 * `Anyone`.
 */
export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentPrincipal }
>()("@durablehooks/api/Authentication", {
  error: [Unauthorized, ServiceUnavailable],
}) {}

/** What any endpoint that checks access can fail with. */
const refused = [
  Forbidden.pipe(HttpApiSchema.status(403)),
  ServiceUnavailable,
] as const;

const summary = (text: string) => OpenApi.annotations({ summary: text });

export class SessionGroup extends HttpApiGroup.make("session")
  .add(
    HttpApiEndpoint.get("whoami", "/whoami", {
      success: Principal,
    }).annotateMerge(summary("Say who the request's credentials stand for")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Session",
      description: "The caller, as the API sees it.",
    }),
  ) {}

/**
 * Where the parts of this stack are served, for a client to address them.
 * One answer for the whole stack: every environment's webhooks go to the
 * same ingest Worker, each under its own address.
 */
export class Addresses extends Schema.Class<Addresses>(
  "@durablehooks/api/Addresses",
)({
  /**
   * The ingest Worker's origin, such as `https://in.example.com`, with no
   * trailing slash. A sender posts to `<ingest>/in/<address>/<source>`.
   */
  ingest: Schema.String,
  /**
   * This API's own origin, such as `https://api.example.com`, with no
   * trailing slash: the address `dh` is given with `--api-url`. A browser
   * reaches the API through the web origin instead, which is not this.
   * `null` when the Worker does not know its own address, and from an
   * older server, which did not say it.
   */
  api: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
}) {}

export class AddressesGroup extends HttpApiGroup.make("addresses")
  .add(
    HttpApiEndpoint.get("get", "/addresses", {
      success: Addresses,
      error: ServiceUnavailable,
    }).annotateMerge(summary("Say where this stack's ingest is served")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Addresses",
      description: "Where the stack's parts are served.",
    }),
  ) {}

export class WorkspacesGroup extends HttpApiGroup.make("workspaces")
  .add(
    HttpApiEndpoint.get("list", "/workspaces", {
      success: Schema.Array(Workspace),
      error: refused,
    }).annotateMerge(summary("List the workspaces you belong to")),
    HttpApiEndpoint.post("create", "/workspaces", {
      payload: Schema.Struct({ name: DisplayName }),
      success: Workspace,
      error: [PlanLimitReached, ...refused],
    }).annotateMerge(
      summary(
        "Create a workspace, with you as its owner. With billing, a person owns at most two on Free",
      ),
    ),
    HttpApiEndpoint.get("members", "/workspaces/:workspaceId/members", {
      params: { workspaceId: WorkspaceId },
      success: Schema.Array(Member),
      error: refused,
    }).annotateMerge(summary("List the people in a workspace")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Workspaces",
      description: "The unit of membership. A workspace owns environments.",
    }),
  ) {}

/**
 * What every invitation endpoint can also answer: 404 `MailOff` on a
 * deployment that sends no mail, where invitations are not there.
 */
const noMail = MailOff.pipe(HttpApiSchema.status(404));

/** A member's own invitation's identifier, as the link in its mail carries it. */
const invitationParams = { invitationId: InvitationId };

/**
 * Inviting people into a workspace, on a deployment that sends mail. For a
 * member whose role lets them invite (an owner or an admin): invite, list
 * what is pending, send one again, revoke one. For the person invited,
 * signed in with the invited address and that address confirmed: read the
 * invitation, accept it, decline it. To anyone else an invitation is
 * `InvitationNotFound`, whether or not it exists.
 */
export class InvitationsGroup extends HttpApiGroup.make("invitations")
  .add(
    HttpApiEndpoint.post("invite", "/workspaces/:workspaceId/invitations", {
      params: { workspaceId: WorkspaceId },
      payload: Schema.Struct({ email: EmailAddress, role: WorkspaceRole }),
      success: SentInvitation,
      error: [
        AlreadyMember.pipe(HttpApiSchema.status(409)),
        InvitedMeanwhile.pipe(HttpApiSchema.status(409)),
        AddressNotInvitable.pipe(HttpApiSchema.status(400)),
        InvitedRecently.pipe(HttpApiSchema.status(429)),
        PlanLimitReached,
        TooManyRequests,
        noMail,
        ...refused,
      ],
    }).annotateMerge(
      OpenApi.annotations({
        summary: "Invite someone to a workspace, by mail",
        description:
          "Replaces a pending invitation the address had to this workspace, if the caller may give its role; one made while this was asked is left standing (`InvitedMeanwhile`). Nobody may give a role above their own; a member may not invite. `mail` says whether the mail went; the invitation stands either way. With billing, refused (`PlanLimitReached`) where members and pending invitations already make as many as the plan includes.",
      }),
    ),
    HttpApiEndpoint.get("pending", "/workspaces/:workspaceId/invitations", {
      params: { workspaceId: WorkspaceId },
      success: Schema.Array(PendingInvitation),
      error: [noMail, ...refused],
    }).annotateMerge(
      summary("List a workspace's pending invitations, newest first"),
    ),
    HttpApiEndpoint.post(
      "sendAgain",
      "/workspaces/:workspaceId/invitations/:invitationId/send",
      {
        params: { workspaceId: WorkspaceId, ...invitationParams },
        success: SentInvitation,
        error: [
          InvitationNotFound.pipe(HttpApiSchema.status(404)),
          InvitedRecently.pipe(HttpApiSchema.status(429)),
          TooManyRequests,
          noMail,
          ...refused,
        ],
      },
    ).annotateMerge(
      summary("Mail a pending invitation again: it works for 7 days from now"),
    ),
    HttpApiEndpoint.delete(
      "revoke",
      "/workspaces/:workspaceId/invitations/:invitationId",
      {
        params: { workspaceId: WorkspaceId, ...invitationParams },
        success: HttpApiSchema.NoContent,
        error: [
          InvitationNotFound.pipe(HttpApiSchema.status(404)),
          noMail,
          ...refused,
        ],
      },
    ).annotateMerge(summary("Revoke a pending invitation")),
    HttpApiEndpoint.get("read", "/invitations/:invitationId", {
      params: invitationParams,
      success: ReceivedInvitation,
      error: [
        InvitationNotFound.pipe(HttpApiSchema.status(404)),
        AddressNotConfirmed.pipe(HttpApiSchema.status(403)),
        noMail,
        ...refused,
      ],
    }).annotateMerge(
      summary("Read an invitation sent to your address, and where it stands"),
    ),
    HttpApiEndpoint.post("accept", "/invitations/:invitationId/accept", {
      params: invitationParams,
      success: AcceptedInvitation,
      error: [
        InvitationNotFound.pipe(HttpApiSchema.status(404)),
        InvitationNotPending.pipe(HttpApiSchema.status(409)),
        AddressNotConfirmed.pipe(HttpApiSchema.status(403)),
        PlanLimitReached,
        noMail,
        ...refused,
      ],
    }).annotateMerge(
      summary("Accept an invitation: join the workspace with its role"),
    ),
    HttpApiEndpoint.post("decline", "/invitations/:invitationId/decline", {
      params: invitationParams,
      success: HttpApiSchema.NoContent,
      error: [
        InvitationNotFound.pipe(HttpApiSchema.status(404)),
        InvitationNotPending.pipe(HttpApiSchema.status(409)),
        AddressNotConfirmed.pipe(HttpApiSchema.status(403)),
        noMail,
        ...refused,
      ],
    }).annotateMerge(summary("Decline an invitation")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Invitations",
      description:
        "Bringing people into a workspace by mail. Only on a deployment that sends mail.",
    }),
  ) {}

export class EnvironmentsGroup extends HttpApiGroup.make("environments")
  .add(
    HttpApiEndpoint.get("list", "/workspaces/:workspaceId/environments", {
      params: { workspaceId: WorkspaceId },
      success: Schema.Array(Environment),
      error: refused,
    }).annotateMerge(summary("List a workspace's environments")),
    HttpApiEndpoint.post("create", "/workspaces/:workspaceId/environments", {
      params: { workspaceId: WorkspaceId },
      payload: Schema.Struct({ name: DisplayName }),
      success: Environment,
      error: [PlanLimitReached, ...refused],
    }).annotateMerge(
      summary(
        "Create an environment in a workspace. With billing, Free includes two, a member's local one not counted",
      ),
    ),
    HttpApiEndpoint.post(
      "local",
      "/workspaces/:workspaceId/environments/local",
      {
        params: { workspaceId: WorkspaceId },
        success: Environment,
        error: refused,
      },
    ).annotateMerge(
      summary(
        "Open your own local environment in a workspace, making it the first time",
      ),
    ),
    HttpApiEndpoint.get("get", "/environments/:environmentId", {
      params: { environmentId: EnvironmentId },
      success: Environment,
      error: refused,
    }).annotateMerge(
      summary("Read an environment's name and the slug of its ingest address"),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Environments",
      description:
        "Each environment has its own webhook data and its own ingest address.",
    }),
  ) {}

export class KeysGroup extends HttpApiGroup.make("keys")
  .add(
    HttpApiEndpoint.get("list", "/environments/:environmentId/keys", {
      params: { environmentId: EnvironmentId },
      success: Schema.Array(ApiKey),
      error: refused,
    }).annotateMerge(summary("List an environment's API keys")),
    HttpApiEndpoint.post("issue", "/environments/:environmentId/keys", {
      params: { environmentId: EnvironmentId },
      payload: Schema.Struct({ name: DisplayName }),
      success: IssuedApiKey,
      error: refused,
    }).annotateMerge(
      summary("Issue an API key. Its secret is in this response and no other"),
    ),
    HttpApiEndpoint.delete(
      "revoke",
      "/environments/:environmentId/keys/:keyId",
      {
        params: { environmentId: EnvironmentId, keyId: ApiKeyId },
        success: ApiKey,
        error: [ApiKeyNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(summary("Revoke an API key")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "API keys",
      description: "Credentials for programs. A key works in one environment.",
    }),
  ) {}

export class RequestsGroup extends HttpApiGroup.make("requests")
  .add(
    HttpApiEndpoint.get("list", "/environments/:environmentId/requests", {
      params: { environmentId: EnvironmentId },
      query: {
        limit: Schema.optional(PageSize),
        before: Schema.optional(RequestId),
        source: Schema.optional(Schema.String),
        /** Exclude generated tests with sender, or return only tests. */
        origin: Schema.optional(RequestOrigin),
        deliveries: Schema.optional(DeliveriesFilter),
        since: Schema.optional(Since),
        /** `verified`, `failed` (held or reported), or `none`: not checked. */
        verification: Schema.optional(VerificationFilter),
        /**
         * Up to three paths into each JSON body, separated by commas
         * (`data.object.amount,type`), each read as the row's `fields`.
         * A string, read by the handler (`RequestFields.ts`), so a path
         * it refuses is a 400 that says why.
         */
        fields: Schema.optional(Schema.String),
        /**
         * A search of bodies and headers (`SearchQuery.ts` in the delivery
         * context): `path:value`, `header.name:value`, words and "quoted
         * text", every term to match. A string, read by the handler
         * (`RequestSearch.ts`), so a search it refuses is a 400 that names
         * the term. A call searches a bounded number of the newest
         * requests and says how far (`searched`).
         */
        q: Schema.optional(Schema.String),
      },
      success: RequestListPage,
      error: [
        InvalidField.pipe(HttpApiSchema.status(400)),
        InvalidSearch.pipe(HttpApiSchema.status(400)),
        ...refused,
      ],
    }).annotateMerge(
      summary(
        "List an environment's requests, newest first, each with its event type, its verdict and where its deliveries stand, and with `fields`, the value at each path in its JSON body; with `q`, only those a search of their bodies and headers matches",
      ),
    ),
    // Before `get`, and a static segment: the router takes `verify` as
    // this endpoint's, never as a request's identifier.
    HttpApiEndpoint.post(
      "verifyHeld",
      "/environments/:environmentId/requests/verify",
      {
        params: { environmentId: EnvironmentId },
        payload: CheckAgainPayload,
        success: RequestChecks,
        error: [SecretUnreadable.pipe(HttpApiSchema.status(500)), ...refused],
      },
    ).annotateMerge(
      summary(
        "Check held requests again, newest first, up to 100 a call, with what each one's source says now: each passed is delivered. Call again with `before` set to `next` until it is null",
      ),
    ),
    HttpApiEndpoint.get(
      "get",
      "/environments/:environmentId/requests/:requestId",
      {
        params: { environmentId: EnvironmentId, requestId: RequestId },
        success: RequestDetail,
        error: [RequestNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(
      summary(
        "Read one request with its headers, body, and verdict: each step of its check",
      ),
    ),
    HttpApiEndpoint.get(
      "deliveries",
      "/environments/:environmentId/requests/:requestId/deliveries",
      {
        params: { environmentId: EnvironmentId, requestId: RequestId },
        success: Schema.Array(DeliveryDetail),
        error: refused,
      },
    ).annotateMerge(
      summary("Read every delivery a request was given, with their attempts"),
    ),
    HttpApiEndpoint.post(
      "verify",
      "/environments/:environmentId/requests/:requestId/verify",
      {
        params: { environmentId: EnvironmentId, requestId: RequestId },
        success: RequestCheck,
        error: [
          RequestNotFound.pipe(HttpApiSchema.status(404)),
          SecretUnreadable.pipe(HttpApiSchema.status(500)),
          ...refused,
        ],
      },
    ).annotateMerge(
      summary(
        "Check a held request again with what its source says now, its timestamp read against when it arrived: delivered if it passes, or if its source no longer holds what fails. A request not held is left as it is",
      ),
    ),
    // The same path as `replay`, read: what a replay would do now.
    HttpApiEndpoint.get(
      "replayPlan",
      "/environments/:environmentId/requests/:requestId/replay",
      {
        params: { environmentId: EnvironmentId, requestId: RequestId },
        query: {
          /** Only this destination. Absent: every one routing gives. */
          destination: Schema.optional(Schema.String),
        },
        success: ReplayPlan,
        error: [RequestNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(
      summary(
        "Read what replaying a request would do now, without doing it: the routing version, each destination it would go to (its name, who sends it, its origin without path or query, and the delivery it already has there), and whether it would be refused. Send the version and destinations back as `expect` to replay only that",
      ),
    ),
    HttpApiEndpoint.post(
      "replay",
      "/environments/:environmentId/requests/:requestId/replay",
      {
        params: { environmentId: EnvironmentId, requestId: RequestId },
        payload: Schema.Struct({
          /** Only to this destination. Absent: every one routing gives. */
          destination: Schema.optional(Schema.String),
          /**
           * What was confirmed (`replayPlan`): refused, with nothing sent,
           * unless routing is at that version and each delivery is as it
           * was, destination for destination. Absent: replayed as routing
           * has it now.
           */
          expect: Schema.optionalKey(RequestExpectation),
        }),
        success: Schema.Array(Delivery),
        error: [
          RequestNotFound.pipe(HttpApiSchema.status(404)),
          RequestHeld.pipe(HttpApiSchema.status(409)),
          RequestUnverified.pipe(HttpApiSchema.status(409)),
          DestinationMoved.pipe(HttpApiSchema.status(409)),
          ReplayStale.pipe(HttpApiSchema.status(409)),
          ...refused,
        ],
      },
    )
      .annotate(HttpApi.ParseOptions, { onExcessProperty: "error" })
      .annotate(HttpApi.HeadersParseOptions, {})
      .annotateMerge(
        summary(
          "Replay a request to where routing sends its source now: its delivery to each destination is attempted again, and one it has none for is created. Refused if verification holds it, if its source now enforces verification and it was never verified, or if a delivery it has was made for the other sender than routing now gives its destination, since it would go to its old address. With `expect`, refused with nothing sent if routing or a delivery changed since",
        ),
      ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Requests",
      description: "Webhooks as they were received.",
    }),
  ) {}

export class DeliveriesGroup extends HttpApiGroup.make("deliveries")
  .add(
    HttpApiEndpoint.get("list", "/environments/:environmentId/deliveries", {
      params: { environmentId: EnvironmentId },
      query: {
        limit: Schema.optional(PageSize),
        before: Schema.optional(DeliveryId),
        status: Schema.optional(DeliveryStatus),
        destination: Schema.optional(Schema.String),
        since: Schema.optional(Since),
      },
      success: DeliveryPage,
      error: refused,
    }).annotateMerge(summary("List an environment's deliveries, newest first")),
    // Before `get`, and a static segment: the router takes `count` as this
    // endpoint's, never as a delivery's identifier.
    HttpApiEndpoint.get(
      "count",
      "/environments/:environmentId/deliveries/count",
      {
        params: { environmentId: EnvironmentId },
        query: {
          status: DeliveryStatus,
          destination: Schema.optional(Schema.String),
          since: Schema.optional(Since),
        },
        success: DeliveryCount,
        error: refused,
      },
    ).annotateMerge(
      summary(
        "Count an environment's deliveries in a state now, up to 100: `more` says there are more",
      ),
    ),
    HttpApiEndpoint.get(
      "get",
      "/environments/:environmentId/deliveries/:deliveryId",
      {
        params: { environmentId: EnvironmentId, deliveryId: DeliveryId },
        success: DeliveryDetail,
        error: [DeliveryNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(summary("Read one delivery with its attempts")),
    HttpApiEndpoint.post(
      "replay",
      "/environments/:environmentId/deliveries/:deliveryId/replay",
      {
        params: { environmentId: EnvironmentId, deliveryId: DeliveryId },
        // No body, as every client sent before `expect`, reads as none.
        // Effect maps an empty JSON body to null only for an explicit
        // null payload alternative. Keep invalid nonempty bodies invalid.
        payload: [
          Schema.Null,
          Schema.Struct({
            /**
             * The delivery as it was shown: refused, with nothing sent, if
             * its status or attempts changed since, or if routing is not
             * at `routingVersion` (from `replayPlan`); without a version,
             * if its destination now points elsewhere than its last
             * attempt went.
             */
            expect: Schema.optionalKey(DeliveryReplayExpectation),
          }),
        ],
        success: Delivery,
        error: [
          DeliveryNotFound.pipe(HttpApiSchema.status(404)),
          RequestUnverified.pipe(HttpApiSchema.status(409)),
          DestinationMoved.pipe(HttpApiSchema.status(409)),
          ReplayStale.pipe(HttpApiSchema.status(409)),
          ...refused,
        ],
      },
    )
      .annotate(HttpApi.ParseOptions, { onExcessProperty: "error" })
      .annotate(HttpApi.HeadersParseOptions, {})
      .annotateMerge(
        summary(
          "Replay a delivery: attempt it again, whatever its status, as another attempt of its own. Refused if its request's source now enforces verification and the request was never verified, or if routing removed its destination or moved it to the other sender, since it would go to its old address. With `expect`, refused with nothing sent if it changed since",
        ),
      ),
    // The same path as `replay`, read: what a replay would do now.
    HttpApiEndpoint.get(
      "replayPlan",
      "/environments/:environmentId/deliveries/:deliveryId/replay",
      {
        params: { environmentId: EnvironmentId, deliveryId: DeliveryId },
        success: DeliveryReplayPlan,
        error: [DeliveryNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(
      summary(
        "Read what replaying a delivery would do now, without doing it: the routing version, who sends it, its origin without path or query, whether that is another address than its last attempt went to, the delivery's status and attempts, and whether it would be refused. Send the version, status and attempts back as `expect` to replay only that",
      ),
    ),
    HttpApiEndpoint.post(
      "cancel",
      "/environments/:environmentId/deliveries/:deliveryId/cancel",
      {
        params: { environmentId: EnvironmentId, deliveryId: DeliveryId },
        success: Delivery,
        error: [
          DeliveryNotFound.pipe(HttpApiSchema.status(404)),
          DeliverySending.pipe(HttpApiSchema.status(409)),
          DeliverySettled.pipe(HttpApiSchema.status(409)),
          ...refused,
        ],
      },
    ).annotateMerge(
      summary(
        "Cancel a pending delivery nobody is sending: nothing more is sent unless it is replayed. One being sent, or settled already, is refused",
      ),
    ),
    HttpApiEndpoint.post(
      "replayMatching",
      "/environments/:environmentId/deliveries/replay",
      {
        params: { environmentId: EnvironmentId },
        payload: ReplayDeliveriesQuery,
        success: ReplayedBatch,
        error: [ReplayStale.pipe(HttpApiSchema.status(409)), ...refused],
      },
    ).annotateMerge(
      summary(
        "Replay failed deliveries, newest first, up to 100 a call: call again with `before` set to `next` until it is null. Those whose source now enforces verification and were never verified stay failed, listed in `withheld`; those whose destination routing removed or moved to the other sender stay failed, listed in `moved`",
      ),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Deliveries",
      description:
        "Requests on their way to a destination, and what came of each attempt.",
    }),
  ) {}

/**
 * Issues: each a destination's failures of one kind, grouped for as long
 * as they last, opened and resolved on their own as attempts are recorded,
 * and acknowledged or resolved by hand. An API key may act on them, as it
 * may replay.
 */
export class IssuesGroup extends HttpApiGroup.make("issues")
  .add(
    HttpApiEndpoint.get("list", "/environments/:environmentId/issues", {
      params: { environmentId: EnvironmentId },
      query: {
        limit: Schema.optional(PageSize),
        before: Schema.optional(IssueId),
        state: Schema.optional(IssueFilter),
      },
      success: IssuePage,
      error: refused,
    }).annotateMerge(
      summary(
        "List an environment's issues, the newest opened first: `state` narrows to open, acknowledged, resolved or live (open and acknowledged); `live` counts every live one",
      ),
    ),
    HttpApiEndpoint.get("get", "/environments/:environmentId/issues/:issueId", {
      params: { environmentId: EnvironmentId, issueId: IssueId },
      success: Issue,
      error: [IssueNotFound.pipe(HttpApiSchema.status(404)), ...refused],
    }).annotateMerge(summary("Read one issue")),
    HttpApiEndpoint.post(
      "acknowledge",
      "/environments/:environmentId/issues/:issueId/acknowledge",
      {
        params: { environmentId: EnvironmentId, issueId: IssueId },
        success: Issue,
        error: [IssueNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(
      summary(
        "Acknowledge an open issue: it stays grouped, and is still resolved by the next success; one past that is answered as it is",
      ),
    ),
    HttpApiEndpoint.post(
      "resolve",
      "/environments/:environmentId/issues/:issueId/resolve",
      {
        params: { environmentId: EnvironmentId, issueId: IssueId },
        success: Issue,
        error: [IssueNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(
      summary(
        "Resolve an issue by hand, for good: the next failure of its kind opens a new one; one resolved already is answered as it is",
      ),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Issues",
      description:
        "A destination's failures of one kind, grouped for as long as they last.",
    }),
  ) {}

/**
 * A request's timeline (docs/timeline.md): everything that happened to one
 * webhook, from its arrival to the last attempt of each delivery, and one
 * attempt read whole when it is chosen (`Timeline.ts`).
 */
export class TimelineGroup extends HttpApiGroup.make("timeline")
  .add(
    HttpApiEndpoint.get(
      "request",
      "/environments/:environmentId/requests/:requestId/timeline",
      {
        params: { environmentId: EnvironmentId, requestId: RequestId },
        success: Timeline,
        error: [RequestNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(
      summary(
        "Read a request's timeline: its stages (Received, Verify, Route, Deliver), each in a state and saying why when it did nothing, and a lane per delivery of its attempts, waits, replays and how it ended",
      ),
    ),
    HttpApiEndpoint.get(
      "attempt",
      "/environments/:environmentId/deliveries/:deliveryId/attempts/:attemptId",
      {
        params: {
          environmentId: EnvironmentId,
          deliveryId: DeliveryId,
          attemptId: AttemptId,
        },
        success: AttemptDetail,
        error: [AttemptNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(
      summary(
        "Read one attempt whole: its response, with the headers it carried, and the headers we sent beside the request's own, a signature described by its secret's last four and never by its value",
      ),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Timeline",
      description:
        "What happened to a webhook, stage by stage and attempt by attempt.",
    }),
  ) {}

export class ActivityGroup extends HttpApiGroup.make("activity")
  .add(
    HttpApiEndpoint.get("get", "/environments/:environmentId/activity", {
      params: { environmentId: EnvironmentId },
      query: { window: Schema.optional(Window) },
      success: Activity,
      error: refused,
    }).annotateMerge(
      summary(
        "Read what an environment received and delivered over the last hour, day or week",
      ),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Activity",
      description:
        "Counts of an environment's requests and deliveries, for an overview.",
    }),
  ) {}

export class RoutingGroup extends HttpApiGroup.make("routing")
  .add(
    HttpApiEndpoint.get("get", "/environments/:environmentId/routing", {
      params: { environmentId: EnvironmentId },
      success: CheckedAppliedRouting,
      error: refused,
    }).annotateMerge(summary("Read the routing in force")),
    HttpApiEndpoint.put("apply", "/environments/:environmentId/routing", {
      params: { environmentId: EnvironmentId },
      query: {
        /**
         * `true`: apply it even if it leaves out what was added one at a
         * time since routing was last applied whole, removing that.
         */
        force: Schema.optional(Schema.Literal("true")),
      },
      // Plain, so a `verify` the registry refuses is answered as
      // `InvalidVerify`, naming the source, and a destination's URL this
      // deployment does not send to as `InvalidDestination`, naming the
      // destination, not as an empty 400 (`SourcesVerify.ts`,
      // `DestinationAddress.ts`).
      payload: RoutingDefinition,
      success: CheckedAppliedRouting,
      error: [
        InvalidVerify.pipe(HttpApiSchema.status(400)),
        InvalidDestination.pipe(HttpApiSchema.status(400)),
        RoutingAhead.pipe(HttpApiSchema.status(409)),
        PlanLimitReached,
        ...refused,
      ],
    }).annotateMerge(
      summary(
        "Replace the environment's routing with this definition, and how its sources are verified. Refused if it leaves out a destination or connection added since routing was last applied whole, unless forced, and, with billing, if it gives a destination more retries than the workspace's plan allows",
      ),
    ),
    HttpApiEndpoint.get(
      "providers",
      "/environments/:environmentId/routing/providers",
      {
        params: { environmentId: EnvironmentId },
        success: Catalogue,
        error: refused,
      },
    ).annotateMerge(
      summary(
        "List supported providers, events, defaults and manual setup instructions",
      ),
    ),
    HttpApiEndpoint.post(
      "authorize",
      "/environments/:environmentId/routing/authorize",
      {
        params: { environmentId: EnvironmentId },
        payload: Intent,
        success: Approval,
        error: [
          SetupError.pipe(HttpApiSchema.status(400)),
          InvalidConnection.pipe(HttpApiSchema.status(400)),
          InvalidDestination.pipe(HttpApiSchema.status(400)),
          DestinationNotFound.pipe(HttpApiSchema.status(404)),
          DestinationExists.pipe(HttpApiSchema.status(409)),
          SourceExists.pipe(HttpApiSchema.status(409)),
          ...refused,
        ],
      },
    ).annotateMerge(
      summary("Start browser approval for a new verified source"),
    ),
    HttpApiEndpoint.get("beginOAuth", "/connections/oauth/:app/start", {
      params: { app: OAuthApp },
      error: refused,
    }).annotateMerge(
      summary(
        "Bind an approval link to a signed-in browser and redirect to the provider",
      ),
    ),
    HttpApiEndpoint.get("finishOAuth", "/connections/oauth/:app/callback", {
      params: { app: OAuthApp },
      error: refused,
    }).annotateMerge(
      summary("Complete provider authorization and open the source"),
    ),
    HttpApiEndpoint.post(
      "setup",
      "/environments/:environmentId/routing/providers",
      {
        params: { environmentId: EnvironmentId },
        payload: Setup,
        success: ConnectionResult,
        error: [
          SetupError.pipe(HttpApiSchema.status(400)),
          SourceExists.pipe(HttpApiSchema.status(409)),
          InvalidConnection.pipe(HttpApiSchema.status(400)),
          InvalidDestination.pipe(HttpApiSchema.status(400)),
          DestinationNotFound.pipe(HttpApiSchema.status(404)),
          DestinationExists.pipe(HttpApiSchema.status(409)),
          ...refused,
        ],
      },
    ).annotateMerge(
      summary(
        "Connect a verified provider source. Supply a one-use token to register its webhook automatically",
      ),
    ),
    HttpApiEndpoint.post(
      "connect",
      "/environments/:environmentId/routing/connections",
      {
        params: { environmentId: EnvironmentId },
        // Plain, so a name or URL refused is answered with what is wrong
        // (`Connections.ts`), not an empty 400.
        payload: ConnectBody,
        success: CheckedAppliedRouting,
        error: [
          SourceExists.pipe(HttpApiSchema.status(409)),
          InvalidConnection.pipe(HttpApiSchema.status(400)),
          InvalidVerify.pipe(HttpApiSchema.status(400)),
          InvalidDestination.pipe(HttpApiSchema.status(400)),
          DestinationNotFound.pipe(HttpApiSchema.status(404)),
          DestinationExists.pipe(HttpApiSchema.status(409)),
          ...refused,
        ],
      },
    ).annotateMerge(
      summary(
        "Send a source's webhooks to a destination, adding the destination when it is new, without replacing routing. A destination already there is never changed. Give target and verify. Choose a signing preset to hold requests until the secret is set and the signature passes. An existing source must enforce that preset. Choose none to keep any existing check and add no new one",
      ),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Routing",
      description:
        "Which destinations a source's webhooks are sent to: applied whole, or connected one at a time.",
    }),
  ) {}

/**
 * Who is listening to an environment through the relay. The socket itself,
 * `GET /v1/environments/:environmentId/relay`, is served beside this API:
 * its answer is a raw 101 carrying a WebSocket (`Relay.ts`).
 */
export class RelayGroup extends HttpApiGroup.make("relay")
  .add(
    HttpApiEndpoint.get("presence", "/environments/:environmentId/presence", {
      params: { environmentId: EnvironmentId },
      success: Presence,
      error: refused,
    }).annotateMerge(
      summary(
        "Read which machine is listening to an environment with `dh listen`, and whether it is online",
      ),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Relay",
      description:
        "A machine running `dh listen`, connected to its environment by a WebSocket.",
    }),
  ) {}

/**
 * A secret as a request carries it or an answer gives it: `Redacted`, so it
 * prints as a placeholder wherever it is shown, and only its JSON is the
 * text. Some text with nothing around it (a pasted secret's trailing
 * newline is refused rather than kept), and no longer than any provider's.
 */
const SecretText = Schema.Redacted(
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(1024),
    Schema.isTrimmed(),
  ),
);

/**
 * A destination's signing secret: what every delivery to it is signed
 * with, in the form Standard Webhooks libraries take (`whsec_...`). An
 * answer that carries one is sent `no-store`.
 */
export class DestinationSecret extends Schema.Class<DestinationSecret>(
  "@durablehooks/api/DestinationSecret",
)({
  destination: Schema.String,
  secret: SecretText,
  lastFour: Schema.String,
  setAt: Schema.DateTimeUtc,
  setBy: Schema.String,
}) {}

/** How long to keep the previous secret, in seconds: none to seven days. */
const KeepPrevious = Schema.Struct({
  keepPreviousSeconds: Schema.optional(KeepPreviousSeconds),
});

/**
 * An environment's secrets (docs/signatures.md): a source's, a provider's
 * secret its webhooks are checked with, which is set and never shown
 * again; and a destination's, ours, which every delivery to it is signed
 * with and which can always be read back.
 */
export class SecretsGroup extends HttpApiGroup.make("secrets")
  .add(
    HttpApiEndpoint.get("list", "/environments/:environmentId/secrets", {
      params: { environmentId: EnvironmentId },
      success: Schema.Array(SecretSummary),
      error: refused,
    }).annotateMerge(
      summary(
        "List the secrets an environment has, by their last four characters, never the secrets",
      ),
    ),
    HttpApiEndpoint.put(
      "setSource",
      "/environments/:environmentId/sources/:source/secret",
      {
        params: { environmentId: EnvironmentId, source: SourceName },
        payload: Schema.Struct({
          secret: SecretText,
          ...KeepPrevious.fields,
        }),
        success: SecretSummary,
        error: [
          TooManySecrets.pipe(HttpApiSchema.status(409)),
          InvalidSecret.pipe(HttpApiSchema.status(400)),
          ...refused,
        ],
      },
    ).annotateMerge(
      summary(
        "Set a source's secret. With keepPreviousSeconds, roll it: the old one is accepted that long beside it. A secret the source's scheme cannot use is refused",
      ),
    ),
    HttpApiEndpoint.delete(
      "removeSource",
      "/environments/:environmentId/sources/:source/secret",
      {
        params: { environmentId: EnvironmentId, source: SourceName },
        error: [SecretNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(summary("Remove a source's secret, and any previous one")),
    HttpApiEndpoint.get(
      "revealDestination",
      "/environments/:environmentId/destinations/:destination/secret",
      {
        params: { environmentId: EnvironmentId, destination: DestinationName },
        success: DestinationSecret,
        error: [
          DestinationNotFound.pipe(HttpApiSchema.status(404)),
          SecretUnreadable.pipe(HttpApiSchema.status(500)),
          ...refused,
        ],
      },
    ).annotateMerge(
      summary(
        "Read a destination's signing secret, made the first time it is asked for",
      ),
    ),
    HttpApiEndpoint.post(
      "rollDestination",
      "/environments/:environmentId/destinations/:destination/secret/roll",
      {
        params: { environmentId: EnvironmentId, destination: DestinationName },
        payload: KeepPrevious,
        success: DestinationSecret,
        error: [
          DestinationNotFound.pipe(HttpApiSchema.status(404)),
          TooManySecrets.pipe(HttpApiSchema.status(409)),
          ...refused,
        ],
      },
    ).annotateMerge(
      summary(
        "Give a destination a new signing secret, keeping the old one for keepPreviousSeconds",
      ),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Secrets",
      description:
        "What a source's webhooks are verified with, and what deliveries to a destination are signed with.",
    }),
  ) {}

/**
 * An environment's alerts (docs/definition.md, "Alerts"): who is told when
 * one of its issues opens and is resolved, by mail to the workspace's
 * members and to a webhook. The webhook's address is set here and never
 * answered: every answer under the path is sent `no-store`.
 */
export class AlertsGroup extends HttpApiGroup.make("alerts")
  .add(
    HttpApiEndpoint.get("get", "/environments/:environmentId/alerts", {
      params: { environmentId: EnvironmentId },
      success: AlertsView,
      error: refused,
    }).annotateMerge(
      summary(
        "Say who an environment's alerts go to: mail, and the webhook by its host and last four",
      ),
    ),
    HttpApiEndpoint.put("set", "/environments/:environmentId/alerts", {
      params: { environmentId: EnvironmentId },
      payload: AlertsChange,
      success: AlertsView,
      error: [
        InvalidWebhookUrl.pipe(HttpApiSchema.status(400)),
        MailNotOffered.pipe(HttpApiSchema.status(409)),
        ...refused,
      ],
    }).annotateMerge(
      summary(
        "Turn mail to the workspace's members on or off, and set or remove (null) the webhook alerts are posted to",
      ),
    ),
    HttpApiEndpoint.post("test", "/environments/:environmentId/alerts/test", {
      params: { environmentId: EnvironmentId },
      success: Schema.Struct({ channels: Schema.Array(Channel) }),
      error: [NothingToAlert.pipe(HttpApiSchema.status(409)), ...refused],
    }).annotateMerge(
      summary(
        "Send a test alert to everyone who is told, the way every alert is sent",
      ),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Alerts",
      description:
        "Who is told when a destination starts failing, and when it is resolved.",
    }),
  ) {}

/**
 * An environment's sources (docs/signatures.md): each one routing names or
 * a webhook has come from, how it verifies, its secret's state, and the
 * verdicts on its webhooks over the last day (`Sources.ts`).
 */
export class SourcesGroup extends HttpApiGroup.make("sources")
  .add(
    HttpApiEndpoint.get("list", "/environments/:environmentId/sources", {
      params: { environmentId: EnvironmentId },
      success: SourcesOverview,
      error: refused,
    }).annotateMerge(
      summary(
        "List an environment's sources: where routing sends each, how it verifies, its secret by its last four characters, its verdicts over the last day, and how many of its requests are held now",
      ),
    ),
    HttpApiEndpoint.post(
      "test",
      "/environments/:environmentId/sources/:source/test",
      {
        params: { environmentId: EnvironmentId, source: SourceName },
        payload: TestEventPayload,
        success: TestEventReceived,
        error: [
          TestEventRefused.pipe(HttpApiSchema.status(409)),
          EnvironmentPaused.pipe(HttpApiSchema.status(409)),
          PayloadTooLarge.pipe(HttpApiSchema.status(413)),
          SecretUnreadable.pipe(HttpApiSchema.status(500)),
          ...refused,
        ],
      },
    ).annotateMerge(
      summary(
        "Send a test event from a source: the body is signed as the source's scheme signs, with its own secret, and received as any webhook, marked as a test. A fault makes it fail its check on purpose. The answer never carries the signature",
      ),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Sources",
      description:
        "Where webhooks come from, and how each source's are verified.",
    }),
  ) {}

/**
 * A person's saved views of an environment's lists: a name and what the
 * list's address said. Each person has their own, which nobody else in
 * the workspace sees; with sign-in off the stack's developer has theirs.
 * An API key has none, and is refused.
 */
export class SavedViewsGroup extends HttpApiGroup.make("savedViews")
  .add(
    HttpApiEndpoint.get("list", "/environments/:environmentId/views", {
      params: { environmentId: EnvironmentId },
      success: Schema.Array(SavedView),
      error: refused,
    }).annotateMerge(
      summary("List your own saved views of an environment, oldest first"),
    ),
    HttpApiEndpoint.post("create", "/environments/:environmentId/views", {
      params: { environmentId: EnvironmentId },
      // Read as text: the name and the search are checked after access,
      // with a message that says why (`InvalidSavedView`).
      payload: Schema.Struct({
        name: Schema.String,
        screen: SavedViewScreen,
        search: SavedViewSearch,
      }),
      success: SavedView,
      error: [
        InvalidSavedView.pipe(HttpApiSchema.status(400)),
        TooManySavedViews.pipe(HttpApiSchema.status(409)),
        ...refused,
      ],
    }).annotateMerge(
      OpenApi.annotations({
        summary: "Save a view of a list",
        description:
          "`screen` is `requests` or `deliveries`; `search` is what its address said, each of its own keys (never a page or an open request). A name has 1 to 60 characters once trimmed. At most 50 a person in an environment.",
      }),
    ),
    HttpApiEndpoint.patch(
      "update",
      "/environments/:environmentId/views/:viewId",
      {
        params: { environmentId: EnvironmentId, viewId: SavedViewId },
        payload: Schema.Struct({
          name: Schema.optional(Schema.String),
          search: Schema.optional(SavedViewSearch),
        }),
        success: SavedView,
        error: [
          InvalidSavedView.pipe(HttpApiSchema.status(400)),
          SavedViewNotFound.pipe(HttpApiSchema.status(404)),
          ...refused,
        ],
      },
    ).annotateMerge(
      summary(
        "Rename a saved view, save it again with another search, or both",
      ),
    ),
    HttpApiEndpoint.delete(
      "remove",
      "/environments/:environmentId/views/:viewId",
      {
        params: { environmentId: EnvironmentId, viewId: SavedViewId },
        success: HttpApiSchema.NoContent,
        error: [SavedViewNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(summary("Remove a saved view")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Saved views",
      description:
        "A person's own names for an environment's lists as they narrowed them.",
    }),
  ) {}

/**
 * How this deployment signs people in, for a screen to read before anyone
 * is signed in: whether to offer a reset by mail, and passkeys.
 */
export class SignInMethods extends Schema.Class<SignInMethods>(
  "@durablehooks/api/SignInMethods",
)({
  /**
   * Whether account mail is on: addresses are confirmed with a code, and a
   * forgotten password can be reset by one. Off, neither exists.
   */
  mail: Schema.Boolean,
  /**
   * Whether passkeys are offered: a person signed in may add one, and
   * anyone may sign in with one. Only where the stack's addresses let a
   * passkey be bound for good (a domain, or `localhost`).
   */
  passkeys: Schema.Boolean,
}) {}

/**
 * The one group anyone may read, signed in or not: it is added after
 * `Authentication`, which covers only the groups before it.
 */
/**
 * A workspace's plan and what it used in the period so far, for its
 * members and a key of any of its environments. With billing off it says
 * only that (`{ billing: false }`).
 */
export class UsageGroup extends HttpApiGroup.make("usage")
  .add(
    HttpApiEndpoint.post(
      "checkout",
      "/workspaces/:workspaceId/billing/checkout",
      {
        params: { workspaceId: WorkspaceId },
        payload: Schema.Struct({ plan: Paid }),
        success: BillingLink,
        error: [...refused, BillingConflict],
      },
    ).annotateMerge(summary("Start hosted checkout for a workspace")),
    HttpApiEndpoint.post("portal", "/workspaces/:workspaceId/billing/portal", {
      params: { workspaceId: WorkspaceId },
      success: BillingLink,
      error: [...refused, BillingConflict],
    }).annotateMerge(summary("Open the workspace billing portal")),
    HttpApiEndpoint.post("change", "/workspaces/:workspaceId/billing/change", {
      params: { workspaceId: WorkspaceId },
      payload: Schema.Struct({ plan: Paid }),
      success: Schema.Struct({ accepted: Schema.Boolean }),
      error: [...refused, BillingConflict],
    }).annotateMerge(summary("Upgrade now or downgrade at renewal")),
    HttpApiEndpoint.get("workspace", "/workspaces/:workspaceId/usage", {
      params: { workspaceId: WorkspaceId },
      success: WorkspaceUsage,
      error: refused,
    }).annotateMerge(
      summary(
        "Read a workspace's plan, its period, and the billable deliveries it used, by environment",
      ),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Usage",
      description:
        "A workspace's plan and what it used, from the ledger, a few minutes behind.",
    }),
  ) {}

export class SignInGroup extends HttpApiGroup.make("signIn")
  .add(
    HttpApiEndpoint.get("methods", "/sign-in", {
      success: SignInMethods,
    }).annotateMerge(
      summary("Say how this deployment signs people in, with no credential"),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Sign-in",
      description: "How people sign in here. Needs no credential.",
    }),
  ) {}

// `middleware` covers only the groups added before it, so it comes after
// every group but the one anyone may read.
export class Api extends HttpApi.make("durablehooks")
  .add(SessionGroup)
  .add(AddressesGroup)
  .add(WorkspacesGroup)
  .add(InvitationsGroup)
  .add(EnvironmentsGroup)
  .add(KeysGroup)
  .add(RequestsGroup)
  .add(DeliveriesGroup)
  .add(IssuesGroup)
  .add(TimelineGroup)
  .add(ActivityGroup)
  .add(RoutingGroup)
  .add(RelayGroup)
  .add(SecretsGroup)
  .add(SourcesGroup)
  .add(SavedViewsGroup)
  .add(AlertsGroup)
  .add(UsageGroup)
  .middleware(Authentication)
  .add(SignInGroup)
  .annotateMerge(OpenApi.annotations({ title: "Durablehooks API" })) {}
