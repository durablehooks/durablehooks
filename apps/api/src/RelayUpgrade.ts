/**
 * The relay's socket (docs/relay.md, section 4): `GET
 * /v1/environments/<id>/relay`, upgraded to a WebSocket that the
 * environment's object holds.
 *
 * It is beside the `HttpApi` router, since its answer is the object's raw
 * 101 carrying the socket, but authenticated as every endpoint is: the
 * principal is resolved by the same `Principals`, and access to the
 * environment is checked before the object is called, so a stranger never
 * wakes one. The object is told who was let in by a header set here
 * (`PrincipalHeader`), which replaces any of that name the caller sent.
 *
 * The same upgrade carries both kinds of relay socket, a listener's and a
 * watcher's; which one is the object's to tell, from the query.
 *
 * A browser cannot set a header on a WebSocket, so the dashboard's watcher
 * is let in by its session cookie, and a cookie goes with the upgrade
 * whichever page opens it. So an upgrade whose credential is not in an
 * `Authorization` header (a cookie) must carry the dashboard's `Origin`, the
 * web Worker's as the stack bound it (`TrustedOrigins.ts`), or it is
 * refused 403 before the object is called. The admin origin, which sign-in
 * also trusts, is not enough: the control plane is no way in to a tenant's
 * relay. A bearer credential (`dh`) is not subject to it: no page can make
 * a browser send one. With sign-in off there is nothing to check.
 *
 * **The machine, remembered.** Once the object has accepted a listener's
 * socket (its 101, for a query that is a `Connect`), the machine's name and
 * the time are written on the environment's row in the directory
 * (`Environments.recordMachine`), so the list of environments can say which
 * are "linked from a machine" without waking every object (docs/relay.md,
 * section 5). A watcher's upgrade, and one the object refused, record
 * nothing; with sign-in off there is no directory to write. It is written
 * before the 101 is returned, not after: this codebase has no work after a
 * response (a key's use is recorded the same way, in line), and in line it
 * cannot be lost with the request. It is a courtesy to a list, so it is
 * bounded (`recordWithin`) and a failure, or running out of time, is logged
 * and the socket opens all the same. The socket is already the object's by
 * then, and `Welcome` already sent: the machine only reads it a moment
 * later. When it is the first machine the environment was ever listened to
 * from (the directory had none), whoever runs the service is told
 * (`MachineLinked`, docs/notices.md): which environment, never which
 * machine. The notices queue never fails and gives up after a second.
 *
 * Every refusal is the JSON form of an error's Schema, as the API's own
 * are (`Refusal.ts`): 400 for an address that names no environment, 401,
 * 403, 426 for a request that is not an upgrade, and 503 when the object
 * could not be reached.
 */
import { ServiceUnavailable, Unauthorized } from "@durablehooks/api/Api";
import { Connect } from "@durablehooks/api/Relay";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import {
  principalHeader,
  PrincipalHeader,
} from "@durablehooks/environment/PrincipalHeader";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Notices } from "@durablehooks/notices/application/Notices";
import { MachineLinked } from "@durablehooks/notices/domain/Notice";
import { Access, Forbidden } from "@durablehooks/tenancy/application/Access";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import { RuntimeContext } from "alchemy";
import { DateTime, Duration, Effect, Exit, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import * as Principals from "./Principals.ts";
import { refusal } from "./Refusal.ts";
import { isTrusted } from "./TrustedOrigins.ts";
import { serviceUnavailable, unavailable } from "./Unavailable.ts";

/** The path the upgrade is served at. */
export const path = "/v1/environments/:environmentId/relay";

/** The address names no environment: it is not an identifier. */
export class BadRequest extends Schema.TaggedError<BadRequest>()("BadRequest", {
  message: Schema.String,
}) {}

/** The request is not a WebSocket upgrade. */
export class UpgradeRequired extends Schema.TaggedError<UpgradeRequired>()(
  "UpgradeRequired",
  { message: Schema.String },
) {}

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const encodePrincipalHeader = Schema.encodeSync(PrincipalHeader);
const decodeConnect = Schema.decodeUnknownOption(Connect);

/**
 * The longest the upgrade waits for the directory to record the machine:
 * one statement, and the control database's own retries of it.
 */
export const recordWithin = Duration.seconds(2);

/**
 * The machine a listener's upgrade names, read as the object reads it: a
 * query with `events` is a watcher's, whatever else it carries, and one
 * that is not a `Connect` of this protocol's version is not let in as a
 * listener.
 */
const listeningMachine = (url: string) => {
  const query = Object.fromEntries(new URL(url, "http://api").searchParams);
  return "events" in query
    ? Option.none()
    : Option.map(decodeConnect(query), (connect) => connect.machine);
};

export const layer = <Stub extends EnvironmentClient.EnvironmentStub>(
  objects: EnvironmentClient.EnvironmentNamespace<Stub>,
  principals: Principals.Options,
  /** The origins a session cookie may open the relay from: the dashboard's. */
  trusted: ReadonlyArray<string>,
) =>
  HttpRouter.use((router) =>
    Effect.gen(function* () {
      const principal = yield* Principals.make(principals);
      const access = yield* Access;
      const environments = yield* Environments;
      const notices = yield* Notices;
      yield* router.add(
        "GET",
        path,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const { environmentId: param } = yield* HttpRouter.params;
          const environmentId = decodeEnvironmentId(param);
          if (Option.isNone(environmentId)) {
            return yield* new BadRequest({
              message: "Invalid environment ID.",
            });
          }
          const who = yield* principal;
          if (
            who._tag !== "Anyone" &&
            request.headers["authorization"] === undefined &&
            !isTrusted(trusted, request.headers["origin"])
          ) {
            return yield* new Forbidden({
              message:
                "Session cookies open the relay only from the dashboard. Send a bearer token.",
            });
          }
          yield* access
            .toEnvironment(who, environmentId.value)
            .pipe(unavailable);
          if (request.headers["upgrade"]?.toLowerCase() !== "websocket") {
            return yield* new UpgradeRequired({
              message: "WebSocket required. Connect with `dh listen`.",
            });
          }
          const forwarded = request.modify({
            headers: {
              ...request.headers,
              [principalHeader]: encodePrincipalHeader(who),
            },
          });
          const response = yield* EnvironmentClient.make(
            objects,
            environmentId.value,
          )
            .relay(forwarded)
            .pipe(
              // Whatever the reason, the socket was not opened, and asking
              // again is all the machine can do: it backs off and does.
              Effect.catch((error) =>
                Effect.logError(
                  "the relay could not reach the object",
                  error,
                ).pipe(Effect.andThen(Effect.fail(serviceUnavailable()))),
              ),
            );
          const machine = listeningMachine(request.url);
          if (response.status === 101 && Option.isSome(machine)) {
            const recorded = yield* environments
              .recordMachine(who, environmentId.value, machine.value)
              .pipe(Effect.timeout(recordWithin), Effect.exit);
            if (Exit.isFailure(recorded)) {
              yield* Effect.logWarning(
                "the directory could not record the listening machine",
                recorded.cause,
              );
            } else if (recorded.value) {
              yield* notices.send(
                new MachineLinked({
                  environmentId: environmentId.value,
                  at: yield* DateTime.now,
                }),
              );
            }
          }
          return response;
        }).pipe(
          Effect.withSpan("ApiWorker.relay"),
          Effect.catchTags({
            BadRequest: (error) => refusal(BadRequest, error, 400),
            Unauthorized: (error) => refusal(Unauthorized, error, 401),
            Forbidden: (error) => refusal(Forbidden, error, 403),
            UpgradeRequired: (error) => refusal(UpgradeRequired, error, 426),
            ServiceUnavailable: (error) =>
              refusal(ServiceUnavailable, error, 503),
          }),
          Effect.provide(RuntimeContext.phantom),
        ),
      );
    }),
  );
