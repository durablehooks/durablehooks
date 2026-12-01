/**
 * Searching requests, run for real against SQLite in memory: each kind of
 * term, every term at once, the list's filters and columns beside a
 * search, and the bounds a call keeps to (so many rows, so many bytes of
 * each body and in all), with a search that stops and goes on.
 */
import { describe, expect } from "bun:test";
import { Requests } from "@durablehooks/delivery/application/Requests";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as SearchQuery from "@durablehooks/delivery/domain/SearchQuery";
import { it } from "@durablehooks/testing/it";
import { sql } from "drizzle-orm";
import { Effect, Result } from "effect";
import { Database } from "../src/Database.ts";
import { receiveInput as input, TestLayer } from "./support.ts";

const json = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));

const termsOf = (text: string): SearchQuery.SearchTerms => {
  const read = SearchQuery.parse(text);
  if (Result.isFailure(read) || read.success === undefined) {
    throw new Error(`not a search: ${text}`);
  }
  return read.success;
};

/** The identifier of the `n`th request inserted by `insertMany`. */
const idAt = (n: number) => `req_${String(n).padStart(26, "0")}` as RequestId;

/**
 * `count` requests straight into the table, the newest last, each a JSON
 * body of `n` and `padding` bytes of `x`: far quicker than receiving them.
 */
const insertMany = (count: number, padding: number, from = 1) =>
  Effect.gen(function* () {
    const db = yield* Database;
    yield* db.run(sql`
      WITH RECURSIVE n(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM n WHERE i < ${from + count - 1})
      INSERT INTO requests
        (id, environment_id, received_at, method, path, query, source,
         headers, body_size, delivery_count, body)
      SELECT printf('req_%026d', i), 'env_01JDK3V8Q2Z5X7W9B4N6M0R1TC', i, 'POST', '/stripe', '', 'stripe',
             json_object('content-type', 'application/json', 'x-n', CAST(i AS TEXT)),
             length(b), 0, b
      FROM (
        SELECT i, CAST(printf('{"n":%d,"tag":"%s","pad":"%s"}', i,
          CASE WHEN i % 1000 = 7 THEN 'needle' ELSE 'hay' END,
          replace(hex(zeroblob(${padding / 2})), '0', 'x')) AS BLOB) AS b
        FROM n
      )
    `);
  });

describe("Searching requests on SQLite", () => {
  it.effect("finds a field, text and a header, every term at once", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const { request: invoice } = yield* requests.receive(
        input({
          headers: {
            "content-type": "application/json",
            "stripe-signature": "t=1,v1=abc",
          },
          body: json({
            type: "invoice.paid",
            data: {
              object: { amount: 1200, currency: "usd", paid: true },
              items: [{ id: "sku_1" }],
            },
            customer: { name: "Acme Inc" },
          }),
        }),
      );
      const { request: push } = yield* requests.receive(
        input({
          source: "github",
          path: "/github",
          headers: {
            "x-github-event": "push",
            "user-agent": "GitHub-Hookshot/1",
          },
          body: json({ ref: "refs/heads/main", amount: "1200", paid: "true" }),
        }),
      );
      const { request: text } = yield* requests.receive(
        input({
          headers: { "content-type": "text/plain" },
          body: new TextEncoder().encode("Card DECLINED: 100%_off {not valid"),
        }),
      );
      const found = (q: string) =>
        requests
          .list({ limit: 10, search: termsOf(q) })
          .pipe(Effect.map((page) => page.items.map((item) => item.id)));

      // A field: a string, a number however written, a boolean, an index;
      // a string that spells the number or the boolean matches too.
      expect(yield* found("type:invoice.paid")).toEqual([invoice.id]);
      expect(yield* found("data.object.amount:1200")).toEqual([invoice.id]);
      expect(yield* found("data.object.amount:1200.0")).toEqual([invoice.id]);
      expect(yield* found("amount:1200")).toEqual([push.id]);
      expect(yield* found("data.object.paid:true")).toEqual([invoice.id]);
      expect(yield* found("paid:true")).toEqual([push.id]);
      expect(yield* found("data.object.paid:1")).toEqual([]);
      expect(yield* found("data.items[0].id:sku_1")).toEqual([invoice.id]);
      expect(yield* found('customer.name:"Acme Inc"')).toEqual([invoice.id]);
      // Equal, not contained, and case counts.
      expect(yield* found("customer.name:Acme")).toEqual([]);
      expect(yield* found("type:INVOICE.PAID")).toEqual([]);
      // Text: in the body or in a header's name or value, any case; % and _
      // are themselves; a body that is not JSON is searched as text.
      expect(yield* found("declined")).toEqual([text.id]);
      expect(yield* found('"card declined"')).toEqual([text.id]);
      expect(yield* found("100%_off")).toEqual([text.id]);
      expect(yield* found("100%")).toEqual([text.id]);
      expect(yield* found("hookshot")).toEqual([push.id]);
      expect(yield* found("x-github-event")).toEqual([push.id]);
      expect(yield* found("ACME")).toEqual([invoice.id]);
      // A header contains the value, any case, its name any case.
      expect(yield* found("header.X-GitHub-Event:PUSH")).toEqual([push.id]);
      expect(yield* found("header.stripe-signature:v1=")).toEqual([invoice.id]);
      expect(yield* found("header.x-github-event:pull")).toEqual([]);
      // Every term must match.
      expect(yield* found("type:invoice.paid usd")).toEqual([invoice.id]);
      expect(yield* found("type:invoice.paid github")).toEqual([]);
      expect(yield* found("json")).toEqual([invoice.id]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("keeps to the list's filters, and reads its columns", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const { request: stripe } = yield* requests.receive(
        input({ body: json({ type: "a", amount: 1 }) }),
      );
      yield* requests.receive(
        input({ source: "github", body: json({ type: "a", amount: 2 }) }),
      );

      const page = yield* requests.list({
        limit: 10,
        source: "stripe",
        search: termsOf("type:a"),
        fields: ["amount"],
      });

      expect(page.items.map((item) => item.id)).toEqual([stripe.id]);
      expect(page.items[0]?.fields).toEqual({ amount: "1" });
      expect(page.next).toBeNull();
      expect(page.searched).toEqual({ rows: 1, until: null });
      // Without a search, nothing says how far one went.
      expect((yield* requests.list({ limit: 10 })).searched).toBeUndefined();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a page of matches goes on from its last, and a search binds no more than a Durable Object allows",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        yield* insertMany(30, 0);
        // Eight terms, each a field that spells a number: the most a
        // search binds. The test database refuses past a hundred.
        const all = termsOf("n:1 n:2 n:3 n:4 n:5 n:6 n:7 n:8");
        expect(
          (yield* requests.list({ limit: 10, search: all })).items,
        ).toEqual([]);

        const first = yield* requests.list({
          limit: 10,
          search: termsOf("tag:hay"),
        });
        expect(first.items.map((item) => item.id)).toEqual(
          [30, 29, 28, 27, 26, 25, 24, 23, 22, 21].map(idAt),
        );
        expect(first.next).toBe(idAt(21));
        expect(first.searched).toEqual({ rows: 10, until: idAt(21) });
        const second = yield* requests.list({
          limit: 10,
          before: first.next ?? undefined,
          search: termsOf("tag:hay"),
        });
        expect(second.items[0]?.id).toBe(idAt(20));
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "searches so many rows a call, says how far, and goes on from there",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        // 2600 requests of about 2 KiB; the needle in 7, 1007 and 2007.
        yield* insertMany(2600, 2048);

        const started = performance.now();
        const first = yield* requests.list({
          limit: 50,
          search: termsOf("needle"),
        });
        const took = performance.now() - started;

        // The newest 2000 (2600 down to 601) hold two.
        expect(first.items.map((item) => item.id)).toEqual([
          idAt(2007),
          idAt(1007),
        ]);
        expect(first.searched).toEqual({
          rows: SearchQuery.scanRows,
          until: idAt(601),
        });
        expect(first.next).toBe(idAt(601));
        // A sanity check, not a benchmark: a call of 2000 rows of 2 KiB
        // takes milliseconds, and the object answers ingest meanwhile.
        expect(took).toBeLessThan(2000);

        const second = yield* requests.list({
          limit: 50,
          before: first.next ?? undefined,
          search: termsOf("needle"),
        });
        expect(second.items.map((item) => item.id)).toEqual([idAt(7)]);
        expect(second.searched).toEqual({ rows: 600, until: null });
        expect(second.next).toBeNull();

        // A field and a header beside it, over the same 2000.
        const both = yield* requests.list({
          limit: 50,
          search: termsOf("tag:needle header.x-n:2007"),
        });
        expect(both.items.map((item) => item.id)).toEqual([idAt(2007)]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a page can be empty with more to search, and the next call moves on",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        yield* insertMany(2001, 0);

        const page = yield* requests.list({
          limit: 50,
          search: termsOf("nothing-here"),
        });

        expect(page.items).toEqual([]);
        expect(page.next).toBe(idAt(2));
        expect(page.searched).toEqual({ rows: 2000, until: idAt(2) });
        const last = yield* requests.list({
          limit: 50,
          before: page.next ?? undefined,
          search: termsOf("nothing-here"),
        });
        expect(last.searched).toEqual({ rows: 1, until: null });
        expect(last.next).toBeNull();
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "searches the first 256 KiB of a body, its fields only when it is no larger, and so many bytes a call",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const big = (needleAt: number, size: number) => {
          const body = new Uint8Array(size).fill(0x20);
          body.set(new TextEncoder().encode("needle"), needleAt);
          return body;
        };
        const { request: early } = yield* requests.receive(
          input({ body: big(100 * 1024, 5 * 1024 * 1024) }),
        );
        yield* requests.receive(
          input({ body: big(SearchQuery.bodyBytes + 10, 5 * 1024 * 1024) }),
        );
        const large = JSON.stringify({
          type: "large",
          pad: "x".repeat(SearchQuery.bodyBytes),
        });
        yield* requests.receive(
          input({ body: new TextEncoder().encode(large) }),
        );

        expect(
          (yield* requests.list({
            limit: 10,
            search: termsOf("needle"),
          })).items.map((item) => item.id),
        ).toEqual([early.id]);
        // Its text is searched, as far as the first 256 KiB...
        expect(
          (yield* requests.list({ limit: 10, search: termsOf("large") })).items,
        ).toHaveLength(1);
        // ...but a body past them is not read as JSON.
        expect(
          (yield* requests.list({ limit: 10, search: termsOf("type:large") }))
            .items,
        ).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("reads no more bytes of body in a call than its bound", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      // 140 bodies of 300 KiB: each costs 256 KiB, so 128 fit a call.
      yield* insertMany(140, 300 * 1024);

      const started = performance.now();
      const page = yield* requests.list({
        limit: 50,
        search: termsOf("needle"),
      });
      const took = performance.now() - started;

      const fit = SearchQuery.scanBytes / SearchQuery.bodyBytes;
      expect(page.searched).toEqual({ rows: fit, until: idAt(140 - fit + 1) });
      expect(page.next).toBe(idAt(140 - fit + 1));
      expect(took).toBeLessThan(2000);
      const rest = yield* requests.list({
        limit: 50,
        before: page.next ?? undefined,
        search: termsOf("needle"),
      });
      expect(rest.searched).toEqual({ rows: 140 - fit, until: null });
      expect(rest.items.map((item) => item.id)).toEqual([idAt(7)]);
    }).pipe(Effect.provide(TestLayer)),
  );
});
