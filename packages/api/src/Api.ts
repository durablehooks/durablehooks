/**
 * The management API: everything a client can ask of Durablehooks, in one
 * definition. The API Worker serves it, the CLI calls it through a client
 * derived from it, and its OpenAPI document comes from it too. A capability
 * that is not here does not exist for clients.
 */
import {
  DeliveryDetail,
  DeliveryNotFound,
  DeliveryPage,
} from "@durablehooks/delivery/application/Deliveries";
import {
  maxPageSize,
  RequestNotFound,
  RequestPage,
} from "@durablehooks/delivery/application/Requests";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { AppliedRouting } from "@durablehooks/routing/application/Routing";
import { DestinationRefused } from "@durablehooks/routing/domain/DestinationPolicy";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Forbidden } from "@durablehooks/tenancy/application/Access";
import {
  ApiKeyNotFound,
  IssuedApiKey,
} from "@durablehooks/tenancy/application/ApiKeys";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Principal } from "@durablehooks/tenancy/domain/Principal";
import {
  DisplayName,
  Workspace,
  WorkspaceId,
} from "@durablehooks/tenancy/domain/Workspace";
import { Context, Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  OpenApi,
} from "effect/http-api";

/** The page size when a client does not ask for one. */
export const defaultPageSize = 50;

/** A page size as it arrives in a query string. */
const PageSize = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: maxPageSize }),
);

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

export class WorkspacesGroup extends HttpApiGroup.make("workspaces")
  .add(
    HttpApiEndpoint.get("list", "/workspaces", {
      success: Schema.Array(Workspace),
      error: refused,
    }).annotateMerge(summary("List the workspaces you belong to")),
    HttpApiEndpoint.post("create", "/workspaces", {
      payload: Schema.Struct({ name: DisplayName }),
      success: Workspace,
      error: refused,
    }).annotateMerge(summary("Create a workspace, with you as its owner")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Workspaces",
      description: "The unit of membership. A workspace owns environments.",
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
      error: refused,
    }).annotateMerge(summary("Create an environment in a workspace")),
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
      },
      success: RequestPage,
      error: refused,
    }).annotateMerge(summary("List an environment's requests, newest first")),
    HttpApiEndpoint.get(
      "get",
      "/environments/:environmentId/requests/:requestId",
      {
        params: { environmentId: EnvironmentId, requestId: RequestId },
        success: ReceivedRequest,
        error: [RequestNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(summary("Read one request with its headers and body")),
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
      },
      success: DeliveryPage,
      error: refused,
    }).annotateMerge(summary("List an environment's deliveries, newest first")),
    HttpApiEndpoint.get(
      "get",
      "/environments/:environmentId/deliveries/:deliveryId",
      {
        params: { environmentId: EnvironmentId, deliveryId: DeliveryId },
        success: DeliveryDetail,
        error: [DeliveryNotFound.pipe(HttpApiSchema.status(404)), ...refused],
      },
    ).annotateMerge(summary("Read one delivery with its attempts")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Deliveries",
      description:
        "Requests on their way to a destination, and what came of each attempt.",
    }),
  ) {}

export class RoutingGroup extends HttpApiGroup.make("routing")
  .add(
    HttpApiEndpoint.get("get", "/environments/:environmentId/routing", {
      params: { environmentId: EnvironmentId },
      success: AppliedRouting,
      error: refused,
    }).annotateMerge(summary("Read the routing in force")),
    HttpApiEndpoint.put("apply", "/environments/:environmentId/routing", {
      params: { environmentId: EnvironmentId },
      payload: RoutingDefinition,
      success: AppliedRouting,
      error: [DestinationRefused.pipe(HttpApiSchema.status(422)), ...refused],
    }).annotateMerge(
      summary("Replace the environment's routing with this definition"),
    ),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Routing",
      description: "Which destinations a source's webhooks are sent to.",
    }),
  ) {}

// `middleware` covers only the groups added before it, so it comes last.
export class Api extends HttpApi.make("durablehooks")
  .add(SessionGroup)
  .add(WorkspacesGroup)
  .add(EnvironmentsGroup)
  .add(KeysGroup)
  .add(RequestsGroup)
  .add(DeliveriesGroup)
  .add(RoutingGroup)
  .middleware(Authentication)
  .annotateMerge(OpenApi.annotations({ title: "Durablehooks API" })) {}
