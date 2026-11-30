/**
 * An environment's secrets through the whole stack: the API Worker, the
 * environment object, its SQLite, and the secrets key the stack makes in
 * the simulator and binds to the environment Worker alone. Sign-in is off
 * here; who may reach these endpoints is `hosted.test.ts`'s.
 *
 * A source's secret is set, listed by its last four, rolled with an
 * overlap and removed. A destination's is made the first time it is
 * revealed and is the same after, is rolled, and is only for a
 * destination routing has. Every answer under a secret's path is
 * `no-store`, and one environment's secrets are not another's.
 */
import { expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import type * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { DateTime, Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Stack from "./Stack.ts";

// Sign-in off, as `bun run dev` runs it: any environment can be used.
process.env["DURABLEHOOKS_AUTH"] = "false";

const { test, stack } = Stack.make();
const { newEnvironment, timeout } = Stack;

const stripe = SourceName.make("stripe");
const app = DestinationName.make("app");

/** Routing with one destination, `app`, which `stripe` goes to. */
const routing = Schema.decodeUnknownSync(RoutingDefinition)({
  destinations: { app: { url: "http://localhost:3000/webhooks" } },
  connections: [{ source: "stripe", destination: "app" }],
});

/** A fresh environment with `routing` applied, and the API's client. */
const setUp = Effect.gen(function* () {
  const { apiUrl } = yield* stack;
  const environmentId = yield* newEnvironment;
  const api = yield* Stack.client(apiUrl);
  yield* Test.getWhenReady(
    `${apiUrl}/v1/environments/${environmentId}/routing`,
  );
  yield* api.routing.apply({ params: { environmentId }, payload: routing });
  return { api, apiUrl, environmentId };
});

const secretOf = (text: string) => Redacted.make(text);

/** A body the typed client would refuse to send, sent as JSON anyway. */
const putRaw = (url: string, body: unknown) =>
  HttpClient.execute(
    HttpClientRequest.put(url).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
  );

test(
  "a source's secret is set, listed by its last four, rolled with an overlap, and removed",
  Effect.gen(function* () {
    const { api, apiUrl, environmentId } = yield* setUp;
    const params = { environmentId, source: stripe };

    const set = yield* api.secrets.setSource({
      params,
      payload: { secret: secretOf("whsec_first_secret_1111") },
    });
    expect(set).toMatchObject({
      kind: "source",
      name: "stripe",
      lastFour: "1111",
      setBy: "anyone",
      previous: [],
    });

    const listed = yield* api.secrets.list({ params: { environmentId } });
    expect(listed).toEqual([set]);
    expect(JSON.stringify(listed)).not.toContain("whsec_first_secret");

    // Rolled, keeping the old one a day.
    const before = yield* DateTime.now;
    const rolled = yield* api.secrets.setSource({
      params,
      payload: {
        secret: secretOf("whsec_second_secret_2222"),
        keepPreviousSeconds: 86_400,
      },
    });
    expect(rolled.lastFour).toBe("2222");
    expect(rolled.previous.map((previous) => previous.lastFour)).toEqual([
      "1111",
    ]);
    const until = DateTime.toEpochMillis(rolled.previous[0]!.acceptedUntil);
    expect(until - DateTime.toEpochMillis(before)).toBeGreaterThanOrEqual(
      86_400_000,
    );
    expect(until - DateTime.toEpochMillis(before)).toBeLessThan(86_460_000);

    // Kept no longer than seven days.
    const tooLong = yield* putRaw(
      `${apiUrl}/v1/environments/${environmentId}/sources/stripe/secret`,
      { secret: "whsec_third_secret_3333", keepPreviousSeconds: 8 * 86_400 },
    );
    expect(tooLong.status).toBe(400);
    expect(
      (yield* api.secrets.list({ params: { environmentId } }))[0]?.lastFour,
    ).toBe("2222");

    yield* api.secrets.removeSource({ params });
    expect(yield* api.secrets.list({ params: { environmentId } })).toEqual([]);
    const again = yield* api.secrets.removeSource({ params }).pipe(Effect.flip);
    expect(again).toMatchObject({ _tag: "SecretNotFound", name: "stripe" });
  }),
  timeout,
);

test(
  "a source needs no routing to be given a secret, and a secret with space around it is refused",
  Effect.gen(function* () {
    const { api, apiUrl, environmentId } = yield* setUp;
    const github = SourceName.make("github");

    const set = yield* api.secrets.setSource({
      params: { environmentId, source: github },
      payload: { secret: secretOf("a-github-secret-1234") },
    });
    const padded = yield* putRaw(
      `${apiUrl}/v1/environments/${environmentId}/sources/github/secret`,
      { secret: "another-github-secret\n" },
    );
    const paddedBody = yield* padded.text;

    expect(set.lastFour).toBe("1234");
    expect(padded.status).toBe(400);
    // The refusal does not quote what it refused.
    expect(paddedBody).not.toContain("another-github-secret");
    expect(
      (yield* api.secrets.list({ params: { environmentId } })).map(
        (summary) => summary.lastFour,
      ),
    ).toEqual(["1234"]);
  }),
  timeout,
);

test(
  "a destination's secret is made the first time it is revealed, the same after, and rolled",
  Effect.gen(function* () {
    const { api, apiUrl, environmentId } = yield* setUp;
    const params = { environmentId, destination: app };

    const [one, two] = yield* Effect.all(
      [
        api.secrets.revealDestination({ params }),
        api.secrets.revealDestination({ params }),
      ],
      { concurrency: 2 },
    );
    const three = yield* api.secrets.revealDestination({ params });
    const text = Redacted.value(one.secret);

    expect(text).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(Redacted.value(two.secret)).toBe(text);
    expect(Redacted.value(three.secret)).toBe(text);
    expect(one).toMatchObject({
      destination: "app",
      lastFour: text.slice(-4),
      setBy: "anyone",
    });

    const rolled = yield* api.secrets.rollDestination({
      params,
      payload: { keepPreviousSeconds: 3_600 },
    });
    const now = yield* api.secrets.revealDestination({ params });
    expect(Redacted.value(rolled.secret)).not.toBe(text);
    expect(Redacted.value(now.secret)).toBe(Redacted.value(rolled.secret));
    const listed = yield* api.secrets.list({ params: { environmentId } });
    expect(
      listed.map((summary) => [
        summary.kind,
        summary.name,
        summary.lastFour,
        summary.previous.map((previous) => previous.lastFour),
      ]),
    ).toEqual([["destination", "app", rolled.lastFour, [text.slice(-4)]]]);

    // An answer that carries a secret is never stored by a cache.
    const raw = yield* HttpClient.get(
      `${apiUrl}/v1/environments/${environmentId}/destinations/app/secret`,
    );
    expect(raw.status).toBe(200);
    expect(raw.headers["cache-control"]).toBe("no-store");
  }),
  timeout,
);

test(
  "a destination routing does not have is refused, and none is made for it",
  Effect.gen(function* () {
    const { api, environmentId } = yield* setUp;
    const nowhere = {
      environmentId,
      destination: DestinationName.make("nowhere"),
    };

    const revealed = yield* api.secrets
      .revealDestination({ params: nowhere })
      .pipe(Effect.flip);
    const rolled = yield* api.secrets
      .rollDestination({ params: nowhere, payload: {} })
      .pipe(Effect.flip);

    expect(revealed).toMatchObject({
      _tag: "DestinationNotFound",
      name: "nowhere",
    });
    expect(rolled._tag).toBe("DestinationNotFound");
    expect(yield* api.secrets.list({ params: { environmentId } })).toEqual([]);
  }),
  timeout,
);

test(
  "one environment's secrets are not another's",
  Effect.gen(function* () {
    const mine = yield* setUp;
    const theirs = yield* setUp;
    const reveal = (environmentId: EnvironmentId.EnvironmentId) =>
      mine.api.secrets.revealDestination({
        params: { environmentId, destination: app },
      });

    yield* mine.api.secrets.setSource({
      params: { environmentId: mine.environmentId, source: stripe },
      payload: { secret: secretOf("whsec_only_mine_9999") },
    });
    const myApp = yield* reveal(mine.environmentId);
    const theirApp = yield* reveal(theirs.environmentId);

    expect(
      (yield* mine.api.secrets.list({
        params: { environmentId: theirs.environmentId },
      })).map((summary) => [summary.kind, summary.name]),
    ).toEqual([["destination", "app"]]);
    expect(Redacted.value(myApp.secret)).not.toBe(
      Redacted.value(theirApp.secret),
    );
  }),
  timeout,
);
