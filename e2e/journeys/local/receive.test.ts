/**
 * A developer on their own machine, with sign-in off, points a provider at
 * an environment and reads back what arrived.
 *
 * The documented promise (README, "What works today"): the ingest endpoint
 * stores any webhook, with its exact bytes, and `dh requests list` and
 * `dh requests get` show it (CONTRIBUTING.md, "Run it locally"): a JSON
 * body, a body that is not text, and an empty one alike.
 *
 * Proven a layer down, where it is cheaper: the 5 MiB limit and the 413
 * above it, which methods a sender may use and the 405 for the rest
 * (`test/integration/receive.test.ts`, `apps/ingest/test`); paging, a
 * provider's headers kept, the event type, `--field` and `--search`
 * (`apps/environment/test/Listing.test.ts`, `test/integration/receive.test.ts`,
 * `apps/cli/test/RequestFormat.test.ts`, and `apps/cli/test/Program.test.ts`
 * for what `dh` refuses before asking).
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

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

const base64 = (bytes: ReadonlyArray<number>) =>
  Buffer.from(bytes).toString("base64");

journey(
  "a developer reads back what was sent exactly: a JSON webhook's method, path, query, headers and body, a binary body byte for byte, and an empty one as empty",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });
    const at = (path: string) => `${open.ingestUrl}/in/${environment}${path}`;

    // A JSON webhook: read back whole, by a program and by a person.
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
    const shown = yield* dh.run("requests", "get", id);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain("/shop/orders?attempt=2&tag=a%20b");
    expect(shown.stdout).toContain("x-shop-signature: sig-123");
    expect(shown.stdout).toContain('"note":"café"');

    // A binary body, not valid UTF-8: one re-encoded as text anywhere
    // would differ.
    const bytes = [0x7b, 0x00, 0xff, 0xfe, 0x10, 0x80, 0xc3, 0x28, 0x7d];
    const binary = yield* Accepted.of(
      yield* acme.emit({ to: at("/binary"), base64: base64(bytes) }),
    );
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
    expect((yield* dh.run("requests", "get", binary.id)).stdout).toContain(
      `(${bytes.length} bytes, not text; use --json for base64)`,
    );

    // An empty body.
    const empty = yield* Accepted.of(yield* acme.emit({ to: at("/empty") }));
    expect(
      (yield* dh.json(StoredRequest, "requests", "get", empty.id)).body,
    ).toBe("");
    expect((yield* dh.run("requests", "get", empty.id)).stdout).toContain(
      "(empty)",
    );

    // The list has the three, newest first, each with its size; the
    // JSON one as it was sent, line and type.
    const page = yield* dh.json(RequestPage, "requests", "list");
    expect(
      page.items.map(({ id, path, bodySize }) => [id, path, bodySize]),
    ).toEqual([
      [empty.id, "/empty", 0],
      [binary.id, "/binary", bytes.length],
      [
        id,
        "/shop/orders",
        Buffer.from(emitted.sent.bodyBase64, "base64").byteLength,
      ],
    ]);
    expect(page.items[2]).toMatchObject({
      method: "POST",
      query: "attempt=2&tag=a%20b",
      contentType: "application/json",
    });
    expect(page.next).toBeNull();
  }),
);
