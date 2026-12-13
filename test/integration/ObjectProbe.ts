/**
 * A Worker for the integration tests alone, never part of the stack that
 * is deployed: it calls an environment's object the way the other Workers
 * do, through `EnvironmentClient`, over plain HTTP the test can reach.
 * `Stack.make({ probe: true })` deploys it beside every Worker of
 * `alchemy.run.ts` (`workers`), so the stack it joins is the real one.
 *
 * It reaches what no public endpoint lets a caller do, so a test can set
 * up state the API would refuse, as a deployment that changed meanwhile
 * would have it:
 *
 * - `POST /environments/<id>/routing` with a routing definition: applied
 *   as stored, past the API's check of where the cloud may send, so a test
 *   has routing stored before that check said `public`
 *   (`destinations.test.ts`);
 * - `POST /environments/<id>/alert-webhook` with `{ url }`: the alert
 *   webhook set the same way;
 * - `POST /environments/<id>/purge`: the object emptied as an operator's
 *   delete empties it, on a stack with sign-in off, answering the final
 *   reports' JSON (`relay.test.ts`, which waits out an eviction once for
 *   every test that needs one).
 *
 * Each answers the JSON form of what the call answers, 410 for an
 * environment that is gone, and 500 with the error for anything else.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  principalHeader,
  PrincipalHeader,
} from "@durablehooks/environment/PrincipalHeader";
import { Anyone } from "@durablehooks/tenancy/domain/Principal";
import { Environment } from "@durablehooks/environment/Environment";
import {
  EnvironmentGone,
  RoutingDefinitionWire,
  UsageReportsWire,
} from "@durablehooks/environment/EnvironmentRpc";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { RuntimeContext } from "alchemy";
import { Effect, Option, Redacted, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

const relayPath = Schema.decodeUnknownOption(
  Schema.TemplateLiteralParser(["/v1/environments/", EnvironmentId, "/relay"]),
);

const WebhookBody = Schema.Struct({ url: Schema.String });

const isGone = Schema.is(EnvironmentGone);

export default class ObjectProbe extends Cloudflare.Worker<ObjectProbe>()(
  "ObjectProbe",
  { main: import.meta.url },
  Effect.gen(function* () {
    const environments = yield* Environment.from(EnvironmentHost);
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "http://probe");
        // Open the real object socket directly in the socket-access lane.
        const relay = relayPath(url.pathname);
        if (Option.isSome(relay)) {
          const id = relay.value[1];
          return yield* EnvironmentClient.make(environments, id).relay(
            request.modify({
              headers: {
                ...request.headers,
                [principalHeader]: Schema.encodeSync(PrincipalHeader)(
                  new Anyone({}),
                ),
              },
            }),
          );
        }
        const [root, id, operation] = url.pathname
          .split("/")
          .filter((part) => part !== "");
        if (root !== "environments" || id === undefined) {
          return HttpServerResponse.text("not found", { status: 404 });
        }
        const environmentId =
          yield* Schema.decodeUnknownEffect(EnvironmentId)(id);
        const environment = EnvironmentClient.make(environments, environmentId);
        const answer = ((): Effect.Effect<unknown, unknown, RuntimeContext> => {
          switch (operation) {
            case "receive":
              return environment
                .receive({
                  environmentId,
                  method: "POST",
                  path: "/stripe",
                  query: "",
                  headers: {},
                  body: new TextEncoder().encode("{}"),
                })
                .pipe(Effect.as(null));
            case "routing":
              return request.json.pipe(
                Effect.flatMap(
                  Schema.decodeUnknownEffect(RoutingDefinitionWire),
                ),
                Effect.flatMap((definition) =>
                  environment.applyRouting(definition, true),
                ),
                Effect.as(null),
              );
            case "alert-webhook":
              return request.json.pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(WebhookBody)),
                Effect.flatMap((input) =>
                  environment.setAlertWebhook({
                    url: Redacted.make(input.url),
                    setBy: "probe",
                  }),
                ),
                Effect.as(null),
              );
            case "purge":
              return environment
                .purge()
                .pipe(Effect.flatMap(Schema.encodeEffect(UsageReportsWire)));
            default:
              return Effect.fail("no such operation" as const);
          }
        })();
        return yield* answer.pipe(
          Effect.map((value) => HttpServerResponse.jsonUnsafe(value ?? null)),
          Effect.catch((error) =>
            Effect.succeed(
              isGone(error)
                ? HttpServerResponse.text("gone", { status: 410 })
                : HttpServerResponse.text(String(error), { status: 500 }),
            ),
          ),
        );
      }).pipe(Effect.orDie),
    };
  }),
) {}
