/**
 * A source's setup is done once its sender has verified, even when the
 * newest request since was not checked (its check removed for a while)
 * or failed. The query keeps the real newest first, so "Last from" never
 * calls an unchecked request verified, and reads one older verified
 * request as the evidence. A verified newest needs no second read.
 */
import { expect } from "bun:test";
import { RequestListPage } from "@durablehooks/api/Verdicts";
import { it } from "@durablehooks/testing/it";
import { Query } from "@effect/ui";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { SourceEvents } from "../../src/app/queries/SourceEvents.ts";
import { environmentId, request, requestId } from "./fixtures.ts";
import { failures, passed, verdict } from "./verdicts.ts";

const encode = Schema.encodeSync(Schema.toCodecJson(RequestListPage));

const verified = request(2, { verification: verdict(passed()) });
const unchecked = request(3, { verification: null });
const failed = request(4, {
  verification: verdict(failures.NoMatch),
});

/**
 * Answers the newest from the sender with `newest`, and the read for an
 * older verified one with `older`, recording each read's query.
 */
const serve = (
  newest: RequestListPage,
  older: RequestListPage = { items: [verified], next: null },
) => {
  const reads: Array<Record<string, string>> = [];
  const client = HttpClient.make((sent, url) => {
    const query = Object.fromEntries(url.searchParams);
    reads.push(query);
    const page = query["verification"] === "verified" ? older : newest;
    return Effect.succeed(
      HttpClientResponse.fromWeb(sent, Response.json(encode(page))),
    );
  }).pipe(
    HttpClient.mapRequest(HttpClientRequest.prependUrl("https://web.test")),
  );
  return { client, reads };
};

const read = (client: HttpClient.HttpClient) =>
  SourceEvents.get({ environmentId, source: "stripe" }).pipe(
    Effect.provide([SourceEvents.layer, Query.layer()]),
    Effect.provideService(HttpClient.HttpClient, client),
  );

const ids = (page: RequestListPage) => page.items.map((item) => item.id);

it.effect(
  "an unchecked newest keeps its place, with the older verified one after it",
  () =>
    Effect.gen(function* () {
      const { client, reads } = serve({
        items: [unchecked],
        next: unchecked.id,
      });
      const page = yield* read(client);
      expect(ids(page)).toEqual([unchecked.id, verified.id]);
      expect(page.items[0]?.verification).toBeNull();
      expect(reads).toEqual([
        { source: "stripe", origin: "sender", limit: "1" },
        {
          source: "stripe",
          origin: "sender",
          limit: "1",
          verification: "verified",
          before: unchecked.id,
        },
      ]);
    }),
);

it.effect("a failed newest reads the older verified one too", () =>
  Effect.gen(function* () {
    const { client, reads } = serve({ items: [failed], next: failed.id });
    expect(ids(yield* read(client))).toEqual([failed.id, verified.id]);
    expect(reads).toHaveLength(2);
  }),
);

it.effect("a verified newest, or nothing older, is the one read", () =>
  Effect.gen(function* () {
    for (const newest of [
      { items: [verified], next: requestId(9) },
      { items: [unchecked], next: null },
      { items: [], next: null },
    ]) {
      const { client, reads } = serve(newest);
      expect(ids(yield* read(client))).toEqual(ids(newest));
      expect(reads).toHaveLength(1);
    }
  }),
);

it.effect("with no older verified one, the newest stands alone", () =>
  Effect.gen(function* () {
    const { client } = serve(
      { items: [unchecked], next: unchecked.id },
      { items: [], next: null },
    );
    const page = yield* read(client);
    expect(ids(page)).toEqual([unchecked.id]);
    expect(page.next).toBeNull();
  }),
);
