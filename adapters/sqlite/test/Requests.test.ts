/**
 * The request use cases, run for real against SQLite in memory. This is the
 * same repository code the environment object runs on Durable Object storage.
 */
import { describe, expect } from "bun:test";
import {
  PayloadTooLarge,
  Requests,
} from "@durablehooks/delivery/application/Requests";
import { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import { RequestRepository } from "@durablehooks/delivery/application/RequestRepository";
import { maxBodyBytes } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { it } from "@durablehooks/testing/it";
import { asc } from "drizzle-orm";
import { DateTime, Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { changeLog } from "../src/schema.ts";
import { environmentId, receiveInput as input, TestLayer } from "./support.ts";

describe("Requests on SQLite", () => {
  it.effect("stores a received request and reads it back unchanged", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      // Raw bytes that are not valid UTF-8 must survive exactly.
      const body = new Uint8Array([0, 255, 254, 16, 128]);

      const { request: summary } = yield* requests.receive(input({ body }));
      const stored = yield* requests.get(summary.id);

      expect(stored.id).toBe(summary.id);
      expect(stored.environmentId).toBe(environmentId);
      expect(stored.method).toBe("POST");
      expect(stored.path).toBe("/stripe");
      expect(stored.query).toBe("attempt=1");
      expect(stored.headers).toEqual({
        "content-type": "application/json",
        "x-signature": "abc",
      });
      expect(stored.body).toEqual(body);
      expect(summary.bodySize).toBe(5);
      expect(summary.contentType).toBe("application/json");
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "filters by sender or test before pagination, also for verified and pending requests",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const verification = new Verification({
          status: "verified",
          mode: "enforce",
          reason: null,
          scheme: "stripe",
          check: { steps: [] },
        });
        const incoming = input({
          verification,
          targets: [
            {
              destination: "billing",
              url: "https://billing.example.com/hooks",
              timeoutSeconds: 30,
              via: "dispatch",
            },
          ],
        });
        const original = yield* requests.receive(incoming);
        for (let i = 0; i < 26; i++) {
          yield* requests.receive({ ...incoming, test: true });
        }
        const query = {
          source: "stripe",
          limit: 1,
          verification: "verified",
        } as const;
        for (const deliveries of [undefined, "pending"] as const) {
          const fromSender = yield* requests.list({
            ...query,
            deliveries,
            origin: "sender",
          });
          expect(fromSender.items.map((item) => item.id)).toEqual([
            original.request.id,
          ]);
          expect(fromSender.next).toBeNull();
          const tests = yield* requests.list({
            ...query,
            deliveries,
            origin: "test",
          });
          expect(tests.items[0]?.test).toBe(true);
          expect(tests.next).not.toBeNull();
          const last = yield* requests.list({
            ...query,
            deliveries,
            origin: "test",
            limit: 26,
          });
          expect(last.items).toHaveLength(26);
          expect(last.next).toBeNull();
        }
        expect((yield* requests.list({ limit: 27 })).items).toHaveLength(27);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("stamps a request with the time it was received", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      yield* TestClock.setTime(Date.UTC(2026, 10, 26, 12, 0, 0));

      const { request: summary } = yield* requests.receive(input());
      const stored = yield* requests.get(summary.id);

      expect(DateTime.formatIso(stored.receivedAt)).toBe(
        "2026-11-26T12:00:00.000Z",
      );
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "since is when it was received, though its identifier was made later",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const at = Date.UTC(2026, 10, 26, 12, 0, 0);
        // Received at noon, stored (and its identifier made) 40 ms later,
        // once its signature was checked.
        yield* TestClock.setTime(at + 40);
        const { request } = yield* requests.receive(
          input({ receivedAt: DateTime.makeUnsafe(at) }),
        );
        const since = (millis: number) =>
          requests
            .list({ limit: 10, since: DateTime.makeUnsafe(millis) })
            .pipe(Effect.map((page) => page.items.map((item) => item.id)));

        expect(yield* since(at)).toEqual([request.id]);
        expect(yield* since(at + 20)).toEqual([]);
        expect(
          yield* requests
            .list({
              limit: 10,
              since: DateTime.makeUnsafe(at + 20),
              deliveries: "pending",
            })
            .pipe(Effect.map((page) => page.items)),
        ).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "since narrows before the page is cut, for requests found by their deliveries",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const at = Date.UTC(2026, 10, 26, 12, 0, 0);
        const billing = {
          destination: "billing",
          url: "https://billing.example.com/hooks",
          timeoutSeconds: 30,
          via: "dispatch",
        } as const;
        // Received and stored just after noon.
        yield* TestClock.setTime(at + 5);
        const { request: wanted } = yield* requests.receive(
          input({ targets: [billing] }),
        );
        // Three received before noon, stored after it: their identifiers
        // are newer than the one wanted, and would fill a page of two with
        // the one more a list reads to know whether another page follows.
        for (const stored of [at + 10, at + 11, at + 12]) {
          yield* TestClock.setTime(stored);
          yield* requests.receive(
            input({
              targets: [billing],
              receivedAt: DateTime.makeUnsafe(at - 10),
            }),
          );
        }

        const page = yield* requests.list({
          limit: 2,
          since: DateTime.makeUnsafe(at),
          deliveries: "pending",
        });

        expect(page.items.map((item) => item.id)).toEqual([wanted.id]);
        expect(page.items[0]?.singleDelivery).toMatchObject({
          destination: "billing",
          status: "pending",
          attemptCount: 0,
          responseStatus: null,
          lastDurationMillis: null,
        });
        expect(page.items[0]?.singleDelivery).not.toHaveProperty("url");
        yield* requests.receive(
          input({
            targets: [billing, { ...billing, destination: "analytics" }],
          }),
        );
        const fanout = (yield* requests.list({ limit: 1 })).items[0];
        expect(fanout?.deliveries.pending).toBe(2);
        expect(fanout?.singleDelivery).toBeUndefined();
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("lists newest first and pages without gaps or repeats", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const received: Array<RequestId> = [];
      for (let i = 0; i < 5; i++) {
        const { request: summary } = yield* requests.receive(
          input({ path: `/hook/${i}` }),
        );
        received.push(summary.id);
        yield* TestClock.adjust("1 second");
      }
      const newestFirst = [...received].reverse();

      const first = yield* requests.list({ limit: 2 });
      const second = yield* requests.list({
        limit: 2,
        before: first.next ?? undefined,
      });
      const third = yield* requests.list({
        limit: 2,
        before: second.next ?? undefined,
      });

      expect(first.items.map((item) => item.id)).toEqual(
        newestFirst.slice(0, 2),
      );
      expect(second.items.map((item) => item.id)).toEqual(
        newestFirst.slice(2, 4),
      );
      expect(third.items.map((item) => item.id)).toEqual(newestFirst.slice(4));
      expect(first.next).toBe(newestFirst[1] ?? null);
      expect(third.next).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("an empty environment lists nothing", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;

      const page = yield* requests.list({ limit: 10 });

      expect(page.items).toEqual([]);
      expect(page.next).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("refuses a body over the limit and stores nothing", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;

      const error = yield* requests
        .receive(input({ body: new Uint8Array(maxBodyBytes + 1) }))
        .pipe(Effect.flip);
      const page = yield* requests.list({ limit: 10 });

      expect(error).toBeInstanceOf(PayloadTooLarge);
      expect(page.items).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("fails with RequestNotFound for an unknown request", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const id = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

      const error = yield* requests.get(id).pipe(Effect.flip);

      expect(error).toBeInstanceOf(RequestNotFound);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "reads a request's summary alone, verdict and all, and nothing for one unknown",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const repository = yield* RequestRepository;
        const verification = new Verification({
          status: "failed",
          mode: "report",
          reason: "NoMatch",
          scheme: "stripe",
          check: { steps: [] },
        });
        const { request } = yield* requests.receive(
          input({ verification, test: true }),
        );

        const found = yield* repository.findSummary(request.id);
        const whole = yield* repository.findById(request.id);

        expect(Option.getOrThrow(found)).toEqual(
          Option.getOrThrow(whole).summary,
        );
        expect(Option.getOrThrow(found).verification).toEqual(verification);
        expect(Option.getOrThrow(found).test).toBe(true);
        expect(
          yield* repository.findSummary(
            RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
          ),
        ).toEqual(Option.none());
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("records each request in the change log, in order", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const db = yield* Database;

      const { request: first } = yield* requests.receive(input({ path: "/a" }));
      const { request: second } = yield* requests.receive(
        input({ path: "/b" }),
      );
      const log = yield* db
        .select()
        .from(changeLog)
        .orderBy(asc(changeLog.seq));

      expect(log.map((row) => [row.kind, row.subjectId])).toEqual([
        ["RequestReceived", first.id],
        ["RequestReceived", second.id],
      ]);
      expect(log[0]?.payload).toMatchObject({
        _tag: "RequestReceived",
        requestId: first.id,
        path: "/a",
        query: "attempt=1",
        source: "stripe",
        contentType: "application/json",
      });
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "reads a request's event type when it is received, keeps it, and logs it",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const db = yield* Database;

        const { request: stripe } = yield* requests.receive(input());
        const { request: github } = yield* requests.receive(
          input({
            path: "/github",
            source: "github",
            headers: {
              "content-type": "application/json",
              "x-github-event": "push",
            },
            body: new TextEncoder().encode('{"ref":"refs/heads/main"}'),
          }),
        );
        const { request: text } = yield* requests.receive(
          input({
            headers: { "content-type": "text/plain" },
            body: new TextEncoder().encode("type: not json"),
          }),
        );

        expect(stripe.eventType).toBe("payment_intent.succeeded");
        expect(github.eventType).toBe("push");
        expect(text.eventType).toBeNull();
        expect((yield* requests.get(stripe.id)).eventType).toBe(
          "payment_intent.succeeded",
        );
        const page = yield* requests.list({ limit: 10 });
        expect(page.items.map((item) => item.eventType)).toEqual([
          null,
          "push",
          "payment_intent.succeeded",
        ]);
        const log = yield* db
          .select()
          .from(changeLog)
          .orderBy(asc(changeLog.seq));
        expect(log[1]?.payload).toMatchObject({ eventType: "push" });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "reads the columns asked for from each row's body, as compact JSON",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const body = (value: unknown) =>
          new TextEncoder().encode(JSON.stringify(value));

        yield* requests.receive(
          input({
            body: body({
              type: "invoice.paid",
              data: { object: { amount: 1200, currency: "usd", paid: true } },
              "line-items": [{ id: "li_1" }],
            }),
          }),
        );
        yield* requests.receive(
          input({ body: new TextEncoder().encode("not json {") }),
        );
        yield* requests.receive(
          input({
            body: body({ data: { object: { amount: "x".repeat(300) } } }),
          }),
        );
        yield* requests.receive(
          input({ body: new Uint8Array([0xff, 0xfe, 0x7b]) }),
        );

        const page = yield* requests.list({
          limit: 10,
          fields: ["data.object.amount", "data.object", "line-items[0].id"],
        });
        const [bytes, long, notJson, paid] = page.items.map(
          (item) => item.fields,
        );

        expect(paid).toEqual({
          "data.object.amount": "1200",
          "data.object": '{"amount":1200,"currency":"usd","paid":true}',
          "line-items[0].id": '"li_1"',
        });
        expect(notJson).toEqual({
          "data.object.amount": null,
          "data.object": null,
          "line-items[0].id": null,
        });
        expect(long?.["data.object.amount"]).toHaveLength(200);
        expect(long?.["data.object.amount"]?.endsWith("…")).toBe(true);
        expect(long?.["line-items[0].id"]).toBeNull();
        expect(bytes?.["data.object"]).toBeNull();
        // None asked for: none read.
        const plain = yield* requests.list({ limit: 10 });
        expect(
          plain.items.every((item) => Object.keys(item.fields).length === 0),
        ).toBe(true);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a full page with three columns binds no more than a Durable Object allows",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        for (let i = 0; i < 101; i++) {
          yield* requests.receive(
            input({
              body: new TextEncoder().encode(
                JSON.stringify({ data: { object: { amount: i } } }),
              ),
            }),
          );
        }

        // The test database refuses a statement past a hundred values, as
        // a Durable Object's does.
        const page = yield* requests.list({
          limit: 100,
          fields: ["data.object.amount", "type", "data"],
        });

        expect(page.items).toHaveLength(100);
        expect(page.next).not.toBeNull();
        expect(page.items[0]?.fields["data.object.amount"]).toBe("100");
        expect(page.items[99]?.fields["data.object.amount"]).toBe("1");
      }).pipe(Effect.provide(TestLayer)),
  );
});
