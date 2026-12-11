/**
 * A developer on their own machine, with sign-in off, points a provider at
 * an environment and reads back what arrived.
 *
 * The documented promise (README, "What works today"): the ingest endpoint
 * stores any webhook, with its exact bytes, and `dh requests list` and
 * `dh requests get` show it (CONTRIBUTING.md, "Run it locally"). Bodies are
 * capped at 5 MiB (docs/definition.md, "Payload bodies"). Lists are paged
 * (docs/definition.md, rule 3; `dh requests list --help`: `--limit`, up to
 * 100, and `--before`).
 *
 * Which methods a sender may use is not documented. The journey about them
 * pins what the stack does today, so a change is noticed.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import * as Http from "../../support/Http.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** What ingest answers a sender that it stored. */
/** `dh requests get --json`: the request as stored, its body in base64. */
const StoredRequest = Schema.Struct({
  id: Schema.String,
  method: Schema.String,
  path: Schema.String,
  query: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.String,
});

/** `dh requests list --json`. */
const RequestPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      method: Schema.String,
      path: Schema.String,
      query: Schema.String,
      bodySize: Schema.Number,
      contentType: Schema.NullOr(Schema.String),
    }),
  ),
  next: Schema.NullOr(Schema.String),
});

const limit = 5 * 1024 * 1024;

/** A fresh environment, its `dh`, and where its sources are. */
const setUp = Effect.gen(function* () {
  const open = yield* OpenStack;
  const environment = yield* Names.environment;
  const dh = yield* Dh.make({ local: open, environment });
  return {
    acme: yield* Acme,
    dh,
    at: (path: string) => `${open.ingestUrl}/in/${environment}${path}`,
  };
});

const base64 = (bytes: ReadonlyArray<number>) =>
  Buffer.from(bytes).toString("base64");

journey(
  "a developer reads back a JSON webhook exactly as it was sent: method, path, query, headers and body",
  Effect.gen(function* () {
    const { acme, dh, at } = yield* setUp;
    const emitted = yield* acme.emit({
      to: at("/shop/orders?attempt=2&tag=a%20b"),
      headers: { "x-shop-signature": "sig-123", "X-Mixed-Case": "Kept" },
      json: { order: 1001, items: ["a", "b"], note: "café" },
    });
    const { id, deliveries } = yield* Accepted.of(emitted);
    // No routing was applied: stored, and sent nowhere.
    expect(deliveries).toEqual([]);

    const stored = yield* dh.json(StoredRequest, "requests", "get", id);
    expect(stored).toMatchObject({
      id,
      method: "POST",
      path: "/shop/orders",
      query: "attempt=2&tag=a%20b",
    });
    expect(stored.body).toBe(emitted.sent.bodyBase64);
    expect(stored.headers).toMatchObject({
      "content-type": "application/json",
      "x-shop-signature": "sig-123",
      "x-mixed-case": "Kept",
    });

    const page = yield* dh.json(RequestPage, "requests", "list");
    expect(page.items).toEqual([
      {
        id,
        method: "POST",
        path: "/shop/orders",
        query: "attempt=2&tag=a%20b",
        bodySize: Buffer.from(emitted.sent.bodyBase64, "base64").byteLength,
        contentType: "application/json",
      },
    ]);
    expect(page.next).toBeNull();

    // Read by a person: the line, the headers, and the body as text.
    const shown = yield* dh.run("requests", "get", id);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain("/shop/orders?attempt=2&tag=a%20b");
    expect(shown.stdout).toContain("x-shop-signature: sig-123");
    expect(shown.stdout).toContain('"note":"café"');
  }),
);

journey(
  "a developer reads back a binary body byte for byte, and an empty one as empty",
  Effect.gen(function* () {
    const { acme, dh, at } = yield* setUp;
    // Not valid UTF-8: a body re-encoded as text anywhere would differ.
    const bytes = [0x7b, 0x00, 0xff, 0xfe, 0x10, 0x80, 0xc3, 0x28, 0x7d];
    const binary = yield* Accepted.of(
      yield* acme.emit({ to: at("/binary"), base64: base64(bytes) }),
    );
    const empty = yield* Accepted.of(yield* acme.emit({ to: at("/empty") }));

    const storedBinary = yield* dh.json(
      StoredRequest,
      "requests",
      "get",
      binary.id,
    );
    expect(storedBinary.body).toBe(base64(bytes));
    expect(storedBinary.headers["content-type"]).toBe(
      "application/octet-stream",
    );
    const shown = yield* dh.run("requests", "get", binary.id);
    expect(shown.stdout).toContain(
      `(${bytes.length} bytes, not text; use --json for base64)`,
    );

    const storedEmpty = yield* dh.json(
      StoredRequest,
      "requests",
      "get",
      empty.id,
    );
    expect(storedEmpty.body).toBe("");
    expect((yield* dh.run("requests", "get", empty.id)).stdout).toContain(
      "(empty)",
    );
    const page = yield* dh.json(RequestPage, "requests", "list");
    expect(page.items.map(({ id, bodySize }) => ({ id, bodySize }))).toEqual([
      { id: empty.id, bodySize: 0 },
      { id: binary.id, bodySize: bytes.length },
    ]);
  }),
);

journey(
  "a body of exactly 5 MiB is stored whole, and one byte more is refused with 413 and stores nothing",
  Effect.gen(function* () {
    const { acme, dh, at } = yield* setUp;
    const atLimit = yield* acme.emit({ to: at("/large"), size: limit });
    const { id } = yield* Accepted.of(atLimit);
    const stored = yield* dh.json(StoredRequest, "requests", "get", id);
    expect(Buffer.from(stored.body, "base64").byteLength).toBe(limit);
    expect(stored.body).toBe(atLimit.sent.bodyBase64);

    // Refused by its declared length, before it is read, and by its real
    // size when no length is declared.
    const refusal = {
      status: 413,
      text: `{"error":"Body exceeds ${limit} bytes"}`,
    };
    const tooLarge = new Uint8Array(limit + 1).fill(0x61);
    for (const framing of ["declared", "chunked"] as const) {
      const over = yield* Http.postRaw(at(`/too-large-${framing}`), {
        headers: { "content-type": "text/plain" },
        body: tooLarge,
        framing,
      });
      expect(over).toEqual(refusal);
    }
    const page = yield* dh.json(RequestPage, "requests", "list");
    expect(page.items.map((item) => item.id)).toEqual([id]);
  }),
  { timeout: 180_000 },
);

journey(
  "a Stripe event and a GitHub push are stored with their signature headers and exact bytes",
  Effect.gen(function* () {
    const { acme, dh, at } = yield* setUp;
    const stripe = yield* acme.emitStripe({ to: at("/stripe") });
    const github = yield* acme.emitGithub({ to: at("/github"), event: "push" });
    for (const emitted of [stripe, github]) {
      const { id } = yield* Accepted.of(emitted);
      const stored = yield* dh.json(StoredRequest, "requests", "get", id);
      expect(stored.body).toBe(emitted.sent.bodyBase64);
      // Every header the provider sent is kept as it was sent.
      expect(stored.headers).toMatchObject(emitted.sent.headers);
    }
    expect(stripe.sent.headers["stripe-signature"]).toMatch(/^t=\d+,v1=/);
    expect(github.sent.headers["x-hub-signature-256"]).toMatch(/^sha256=/);

    // Each is listed with what it says it is about: GitHub's header, the
    // type in Stripe's body (docs/inspecting, "Event type"); and a list
    // asked for a field shows its value from each body, a dash where there
    // is none.
    const listed = yield* dh.run(
      "requests",
      "list",
      "--field",
      "data.object.amount",
    );
    expect(listed.code).toBe(0);
    const [githubLine, stripeLine] = listed.stdout.trim().split("\n");
    expect(githubLine).toMatch(
      /  POST +\/github  .*  push  data\.object\.amount=-$/,
    );
    expect(stripeLine).toMatch(
      /  POST +\/stripe  .*  payment_intent\.succeeded  data\.object\.amount=2000$/,
    );
    // Text is shown without its JSON quotes; `--json` keeps them.
    const currency = yield* dh.run(
      "requests",
      "list",
      "--field",
      "data.object.currency",
    );
    expect(currency.code).toBe(0);
    expect(currency.stdout).toMatch(/  data\.object\.currency=usd$/m);
    const page = yield* dh.json(
      Schema.Struct({
        items: Schema.Array(
          Schema.Struct({
            eventType: Schema.NullOr(Schema.String),
            fields: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
          }),
        ),
      }),
      "requests",
      "list",
      "--field",
      "data.object.currency",
    );
    expect(page.items).toEqual([
      { eventType: "push", fields: { "data.object.currency": null } },
      {
        eventType: "payment_intent.succeeded",
        fields: { "data.object.currency": '"usd"' },
      },
    ]);

    // A path no body can have is refused before anything is asked.
    const refused = yield* dh.run("requests", "list", "--field", "data.*");
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('"data.*" is not a path a list can read');

    // A search of bodies and headers lists only what every term matches
    // (docs/inspecting, "Searching bodies and headers"): a field of the
    // JSON body, a header, or text anywhere.
    const byField = yield* dh.run(
      "requests",
      "list",
      "--search",
      "data.object.amount:2000",
    );
    expect(byField.code).toBe(0);
    expect(byField.stdout.trim().split("\n")).toEqual([
      expect.stringMatching(/  POST +\/stripe  .*  payment_intent\.succeeded$/),
    ]);
    const byHeader = yield* dh.json(
      Schema.Struct({
        items: Schema.Array(Schema.Struct({ path: Schema.String })),
        next: Schema.NullOr(Schema.String),
        searched: Schema.Struct({
          rows: Schema.Number,
          until: Schema.NullOr(Schema.String),
        }),
      }),
      "requests",
      "list",
      "--search",
      "header.X-GitHub-Event:push",
    );
    expect(byHeader.items.map((item) => item.path)).toEqual(["/github"]);
    // It searched to the oldest request: nothing more to go on to.
    expect(byHeader.searched).toEqual({ rows: 2, until: null });
    expect(byHeader.next).toBeNull();
    const none = yield* dh.run(
      "requests",
      "list",
      "--search",
      '"no such text"',
    );
    expect(none.code).toBe(0);
    expect(none.stdout.trim()).toBe("No requests match.");
    // A search that does not read is refused before anything is asked.
    const unread = yield* dh.run("requests", "list", "--search", "a..b:1");
    expect(unread.code).toBe(1);
    expect(unread.stderr).toContain(`"a..b" is not a field's path`);
  }),
);

journey(
  "a sender may use GET, HEAD, PUT, PATCH, DELETE and OPTIONS as well as POST, and any other method is refused with 405",
  Effect.gen(function* () {
    const { acme, dh, at } = yield* setUp;
    // Not documented: this pins what the stack does today.
    const methods = ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"];
    for (const method of methods) {
      const emitted = yield* acme.emit({
        to: at(`/${method.toLowerCase()}`),
        method,
      });
      // A HEAD answer has no body to say which request it stored.
      expect(emitted.answers).toMatchObject([{ status: 200 }]);
    }
    const page = yield* dh.json(RequestPage, "requests", "list");
    expect(
      page.items.map(({ method, path }) => ({ method, path })).reverse(),
    ).toEqual(
      methods.map((method) => ({ method, path: `/${method.toLowerCase()}` })),
    );

    const refused = yield* acme.emit({
      to: at("/propfind"),
      method: "PROPFIND",
    });
    expect(refused.answers).toMatchObject([
      { status: 405, body: '{"error":"Method PROPFIND is not accepted"}' },
    ]);
    const after = yield* dh.json(RequestPage, "requests", "list");
    expect(after.items).toHaveLength(methods.length);
  }),
);

journey(
  "a developer pages through requests, newest first, with --limit and --before",
  Effect.gen(function* () {
    const { acme, dh, at } = yield* setUp;
    const sent = yield* acme.emit({
      to: at("/paged"),
      json: { page: true },
      count: 5,
      concurrency: 1,
    });
    const ids: Array<string> = [];
    for (const answer of sent.answers) {
      ids.push((yield* Accepted.ofAnswer(answer)).id);
    }
    const newestFirst = [...ids].reverse();

    const first = yield* dh.json(
      RequestPage,
      "requests",
      "list",
      "--limit",
      "2",
    );
    expect(first.items.map((item) => item.id)).toEqual(newestFirst.slice(0, 2));
    expect(first.next).toBe(newestFirst[1] ?? "");

    const second = yield* dh.json(
      RequestPage,
      "requests",
      "list",
      "--limit",
      "2",
      "--before",
      first.next ?? "",
    );
    expect(second.items.map((item) => item.id)).toEqual(
      newestFirst.slice(2, 4),
    );

    const last = yield* dh.json(
      RequestPage,
      "requests",
      "list",
      "--limit",
      "2",
      "--before",
      second.next ?? "",
    );
    expect(last.items.map((item) => item.id)).toEqual(newestFirst.slice(4));
    expect(last.next).toBeNull();

    // A person is told how to get the next page.
    const shown = yield* dh.run("requests", "list", "--limit", "2");
    expect(shown.stdout).toContain(`More: --before ${newestFirst[1]}`);
  }),
);
