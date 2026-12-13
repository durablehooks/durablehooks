/** A Slack retry can outlive the incoming webhook, but cannot use a
 * certificate for a different message or deployment. */
import { RuntimeContext } from "alchemy";
import { expect } from "bun:test";
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Slack } from "@durablehooks/notices/application/Slack";
import { Ledger } from "@durablehooks/slack/Ledger";
import * as Actions from "@durablehooks/routing/domain/Actions";
import { Repository } from "@durablehooks/routing/domain/GitHub";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option, Redacted } from "effect";
import { Hex } from "effect/encoding";
import { send } from "../src/Actions.ts";

it.effect(
  "a Slack retry verifies the outgoing notice after the parent expires",
  () =>
    Effect.gen(function* () {
      const environment = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
      const parent = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
      const requestId = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TD");
      const action = {
        source: SourceName.make("github"),
        repository: Repository.make("acme/widgets"),
        channel: "C0123456789",
      };
      const config = {
        environment,
        action,
        githubSecret: Redacted.make("fixture"),
      };
      const bytes = (s: string) => new TextEncoder().encode(s);
      const key = yield* Effect.promise(() =>
        crypto.subtle.importKey(
          "raw",
          bytes("fixture"),
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"],
        ),
      );
      const digest = yield* Effect.promise(() =>
        crypto.subtle.digest("SHA-256", bytes("acme/widgets/pr:42")),
      );
      const id = "github:" + Hex.encode(new Uint8Array(digest));
      const data = {
        key: "pr:42",
        text: "Pull request #42 opened",
        url: "https://github.com/acme/widgets/pull/42",
      };
      const body = JSON.stringify({ id, type: "github.notice", data });
      const signed = bytes(
        "durablehooks.slack.v1\0" +
          JSON.stringify([
            environment,
            action.source,
            Actions.slack(action),
            parent,
            body,
          ]),
      );
      const proof = Hex.encode(
        new Uint8Array(
          yield* Effect.promise(() => crypto.subtle.sign("HMAC", key, signed)),
        ),
      );
      const request = new ReceivedRequest({
        id: requestId,
        environmentId: environment,
        source: "@team",
        headers: {
          "x-durablehooks-parent": parent,
          "x-durablehooks-approval": proof,
        },
        method: "POST",
        path: "/@team",
        query: "",
        receivedAt: yield* DateTime.now,
        body: bytes(body),
        verification: null,
        eventType: null,
        test: false,
      });
      const job = new DispatchJob({
        requestId,
        deliveryId: DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
        url: Actions.slack(action),
        method: "POST",
        headers: {},
        timeoutSeconds: 10,
        body: request.body,
      });
      const run = (stored: ReceivedRequest) =>
        send(
          job,
          environment,
          {
            getRequest: (id) =>
              id === requestId
                ? Effect.succeed(stored)
                : Effect.fail(new RequestNotFound({ id })),
            publish: () => Effect.die("unexpected publish"),
            getRouting: () => Effect.die("unexpected routing"),
          },
          config,
        ).pipe(
          Effect.provide(RuntimeContext.phantom),
          Effect.provideService(
            Ledger,
            Ledger.of({
              claim: () => Effect.succeed("sent"),
              release: () => Effect.void,
              thread: () => Effect.succeed(Option.none()),
              forget: () => Effect.void,
              sent: () => Effect.void,
            }),
          ),
          Effect.provideService(
            Slack,
            Slack.of({
              post: () => Effect.die("already sent"),
              update: () => Effect.void,
            }),
          ),
        );
      expect((yield* run(request)).outcome.status).toBe(204);
      expect(
        (yield* run(
          new ReceivedRequest({
            ...request,
            body: bytes(body.replace("opened", "closed")),
          }),
        )).outcome.status,
      ).toBe(403);
    }),
);
