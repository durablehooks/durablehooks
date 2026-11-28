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
 * the operator calling. What an operator is shown is the directory and the
 * operator log: never a tenant's webhook bodies or headers.
 */
import { Forbidden } from "@durablehooks/tenancy/application/Access";
import {
  maxPageSize,
  OperatorLogPage,
} from "@durablehooks/tenancy/application/OperatorLog";
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import { OperatorActionId } from "@durablehooks/tenancy/domain/OperatorAction";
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

export class OperatorGroup extends HttpApiGroup.make("operator")
  .add(
    HttpApiEndpoint.get("whoami", "/operator", {
      success: Operator,
    }).annotateMerge(summary("Say which operator is signed in")),
  )
  .prefix("/v1")
  .annotateMerge(
    OpenApi.annotations({
      title: "Operator",
      description: "The operator calling.",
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

// `middleware` covers only the groups added before it, so it comes last.
export class AdminApi extends HttpApi.make("durablehooks-admin")
  .add(OperatorGroup)
  .add(LogGroup)
  .middleware(OperatorAuthentication)
  .annotateMerge(
    OpenApi.annotations({ title: "Durablehooks control plane" }),
  ) {}
