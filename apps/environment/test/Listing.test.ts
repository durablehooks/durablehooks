/**
 * The requests list, as the object reads it: a request's event type read
 * when it is received, the columns a list asks for read from each JSON
 * body, the search of bodies and headers (every term at once, with the
 * other filters, and how far it searched), and paging newest first. Each
 * query is read from its text as the API Worker reads it
 * (`RequestFields.read`, `RequestSearch.read`). On the harness
 * (`support/ObjectHarness.ts`), as ingest hands the object each webhook.
 *
 * What the API answers a column or a search it cannot read (400, naming
 * it) is the integration layer's (`test/integration/receive.test.ts`).
 */
import { expect } from "bun:test";
import * as RequestFields from "@durablehooks/api/RequestFields";
import * as RequestSearch from "@durablehooks/api/RequestSearch";
import type { ListRequestsQuery } from "@durablehooks/delivery/application/RequestPage";
import { it } from "@durablehooks/testing/it";
import { Effect, Result } from "effect";
import * as ObjectHarness from "./support/ObjectHarness.ts";

/** A page as the API asks for one when told no size. */
const limit = 50;

const json = (value: unknown) => JSON.stringify(value);

/** A list's query, its columns and search read from text as the API reads them. */
const query = (
  text: { readonly fields?: string; readonly q?: string },
  rest: Omit<ListRequestsQuery, "limit" | "fields" | "search"> & {
    readonly limit?: number;
  } = {},
): ListRequestsQuery => ({
  ...rest,
  limit: rest.limit ?? limit,
  fields: Result.getOrThrow(RequestFields.read(text.fields)),
  search: Result.getOrThrow(RequestSearch.read(text.q)),
});

it.effect(
  "a request's event type is read at receive, and a list reads the columns it is asked for",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.receive("/stripe", {
        headers: { "content-type": "application/json" },
        body: json({
          type: "invoice.paid",
          data: { object: { amount: 1200, currency: "usd" } },
        }),
      });
      yield* h.receive("/github", {
        headers: {
          "content-type": "application/json",
          "x-github-event": "push",
        },
        body: json({ ref: "refs/heads/main" }),
      });
      yield* h.receive("/plain", {
        headers: { "content-type": "text/plain" },
        body: "type=nothing",
      });

      const page = yield* h.client.listRequests(
        query({ fields: "data.object.amount,data.object.currency" }),
      );
      expect(
        page.items.map((item) => [item.path, item.eventType, item.fields]),
      ).toEqual([
        [
          "/plain",
          null,
          { "data.object.amount": null, "data.object.currency": null },
        ],
        [
          "/github",
          "push",
          { "data.object.amount": null, "data.object.currency": null },
        ],
        [
          "/stripe",
          "invoice.paid",
          { "data.object.amount": "1200", "data.object.currency": '"usd"' },
        ],
      ]);
      const [, , stripe] = page.items;
      if (stripe === undefined) throw new Error("unreachable");
      const stored = yield* h.client.getRequest(stripe.id);
      expect(stored.eventType).toBe("invoice.paid");
    }),
);

it.effect(
  "a list is searched by a field of the body, by text and by a header, every term at once",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.receive("/stripe", {
        headers: { "content-type": "application/json" },
        body: json({
          type: "invoice.paid",
          data: { object: { amount: 1200, customer: "Acme Inc" } },
        }),
      });
      yield* h.receive("/github", {
        headers: {
          "content-type": "application/json",
          "x-github-event": "push",
        },
        body: json({ ref: "refs/heads/main" }),
      });
      yield* h.receive("/plain", {
        headers: { "content-type": "text/plain" },
        body: "Card DECLINED for acme",
      });
      const paths = (q: string) =>
        h.client
          .listRequests(query({ q, fields: "type" }))
          .pipe(Effect.map((page) => page.items.map((item) => item.path)));

      expect(yield* paths("type:invoice.paid")).toEqual(["/stripe"]);
      expect(yield* paths("data.object.amount:1200")).toEqual(["/stripe"]);
      expect(yield* paths('data.object.customer:"Acme Inc"')).toEqual([
        "/stripe",
      ]);
      expect(yield* paths("acme")).toEqual(["/plain", "/stripe"]);
      expect(yield* paths('"card declined"')).toEqual(["/plain"]);
      expect(yield* paths("header.X-GitHub-Event:PUSH")).toEqual(["/github"]);
      expect(yield* paths("acme type:invoice.paid")).toEqual(["/stripe"]);
      // With the other filters, and the columns, and how far it searched.
      const page = yield* h.client.listRequests(
        query({ q: "acme", fields: "type" }, { source: "stripe" }),
      );
      expect(page.items.map((item) => item.fields)).toEqual([
        { type: '"invoice.paid"' },
      ]);
      expect(page.searched).toEqual({ rows: 1, until: null });
      expect(page.next).toBeNull();
      // Without a search, nothing says how far one went.
      const plain = yield* h.client.listRequests({ limit });
      expect(plain.searched).toBeUndefined();
    }),
);

it.effect(
  "a list pages newest first: each page's next is where the following one begins, and the last has none",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const sent: Array<string> = [];
      for (let i = 0; i < 5; i++) {
        sent.push((yield* h.receive(`/paged/${i}`)).request.id);
      }
      const newestFirst = [...sent].reverse();

      const first = yield* h.client.listRequests({ limit: 2 });
      const second = yield* h.client.listRequests({
        limit: 2,
        ...(first.next === null ? {} : { before: first.next }),
      });
      const last = yield* h.client.listRequests({
        limit: 2,
        ...(second.next === null ? {} : { before: second.next }),
      });

      expect(first.items.map((item) => String(item.id))).toEqual(
        newestFirst.slice(0, 2),
      );
      expect(String(first.next)).toBe(String(newestFirst[1]));
      expect(second.items.map((item) => String(item.id))).toEqual(
        newestFirst.slice(2, 4),
      );
      expect(last.items.map((item) => String(item.id))).toEqual(
        newestFirst.slice(4),
      );
      expect(last.next).toBeNull();
    }),
);
