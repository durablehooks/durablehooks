/**
 * A developer tries their routing out without curl: `dh send` posts a
 * webhook to the environment, and `dh tail`, left running in another
 * terminal, shows it arrive and what became of each delivery.
 *
 * The documented promises (CONTRIBUTING.md, "Run it locally"; `dh send
 * --help`; `dh tail --help`):
 * - `dh send <source>` posts to the environment's ingest address for that
 *   source, a small JSON test event unless `-d` gives the body (`@file`
 *   reads a file), with each `-H "name: value"` as a header. It says which
 *   request it was stored as and its deliveries; `--json` prints ingest's
 *   own answer, and where it was sent goes to stderr.
 * - `dh tail` says on stderr what it is watching, then prints each request
 *   as it arrives (`-->`), each attempt that failed and will be retried and
 *   each delivery as it settles (`<--`), and each issue as it opens (`!!`)
 *   and is resolved (`ok`), until Ctrl-C. With `--json`, one event per
 *   line: `Received`, `Retrying`, `Settled`, `IssueOpened` or
 *   `IssueResolved`. It follows the environment live, so a delivery
 *   `dh listen` sends shows as it settles too.
 *
 * Proven a layer down: that `dh tail` shows nothing from before it
 * started (`apps/cli/test/TailRules.test.ts`, it asks from now;
 * `apps/environment/test/Watching.test.ts`, a watcher from now is sent
 * nothing older). A delivery `dh listen` sends, seen settling in `dh tail`, is
 * `listen.test.ts`'s.
 *
 * The stacks these journeys run on retry twice, 20 ms apart
 * (`DURABLEHOOKS_RETRY_SECONDS`), so an app that answers 500 is tried
 * `attemptsUntilFailed` times, three, and the delivery fails at once.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { journey } from "../../support/Journey.ts";
import { attemptsUntilFailed, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** One line of `dh tail --json`. */
const TailLine = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      _tag: Schema.Literal("Received"),
      request: Schema.Struct({ id: Schema.String, path: Schema.String }),
    }),
    Schema.Struct({
      _tag: Schema.Literal("IssueOpened"),
      destination: Schema.String,
      kind: Schema.String,
      deliveryId: Schema.String,
    }),
    Schema.Struct({
      _tag: Schema.Literals(["Retrying", "Settled"]),
      delivery: Schema.Struct({
        id: Schema.String,
        requestId: Schema.String,
        status: Schema.String,
        responseStatus: Schema.NullOr(Schema.Number),
        attemptCount: Schema.Number,
      }),
    }),
  ]),
);

/** A fresh environment whose `stripe` goes to one Acme receiver. */
const routed = Effect.gen(function* () {
  const open = yield* OpenStack;
  const acme = yield* Acme;
  const environment = yield* Names.environment;
  const receiver = yield* Names.receiver("app");
  const dh = yield* Dh.make({ local: open, environment });
  yield* dh.write(
    "durablehooks.config.ts",
    `export default ${JSON.stringify({
      destinations: { app: { url: acme.hook(receiver) } },
      connections: [{ source: "stripe", destination: "app" }],
    })};\n`,
  );
  expect((yield* dh.run("apply")).code).toBe(0);
  return { open, acme, environment, receiver, dh };
});

/** `dh tail`, started and watching. */
const tailing = (dh: Dh.Dh, ...flags: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const tail = yield* dh.start("tail", ...flags);
    yield* tail.line(/^Watching .+ Ctrl-C to stop\.$/, "15 seconds");
    return tail;
  });

journey(
  "dh send delivers a test event to the app, and dh tail shows it arrive and settle; dh send -d @file sends a file as it is, and --json prints what ingest answered",
  Effect.gen(function* () {
    const { open, acme, environment, receiver, dh } = yield* routed;
    const tail = yield* tailing(dh);

    const sent = yield* dh.run("send", "stripe", "-H", "X-Tag: tried");
    expect(sent.code).toBe(0);
    expect(sent.stderr).toBe(`→ ${open.ingestUrl}/in/${environment}/stripe\n`);
    const [, requestId = ""] =
      /^Received {4}(req_\w+)$/m.exec(sent.stdout) ?? [];
    const [, deliveryId = ""] =
      /^Deliveries {2}(dlv_\w+)$/m.exec(sent.stdout) ?? [];
    expect(requestId).not.toBe("");
    expect(deliveryId).not.toBe("");

    // The app gets a JSON event that says what it is, with the header.
    const arrived = yield* acme.received(receiver, {
      wait: 1,
      timeout: 30_000,
    });
    expect(arrived.count).toBe(1);
    const [request] = arrived.requests;
    expect(request?.headers["content-type"]).toBe("application/json");
    expect(request?.headers["x-tag"]).toBe("tried");
    expect(
      JSON.parse(
        Buffer.from(request?.bodyBase64 ?? "", "base64").toString("utf8"),
      ),
    ).toMatchObject({ type: "durablehooks.test", source: "stripe" });

    // Tail shows the request coming in, with the type its body says, then
    // its delivery going out.
    yield* tail.line(
      new RegExp(
        `-->  ${requestId}  POST +/stripe  \\d+B  application/json  durablehooks\\.test`,
      ),
      "15 seconds",
    );
    yield* tail.line(
      new RegExp(
        `<--  ${deliveryId}  delivered  200  app \\(.+\\)  for ${requestId}$`,
      ),
      "30 seconds",
    );

    // A file, sent as it is, to a source nothing is connected to: stored,
    // sent nowhere, and --json is ingest's own answer.
    const payload = "hello=world&n=1";
    const path = yield* dh.write("payload.txt", payload);
    const answer = yield* dh.json(
      Accepted.Accepted,
      "send",
      "unrouted",
      "-d",
      `@${path}`,
      "-H",
      "content-type: application/x-www-form-urlencoded",
    );
    expect(answer.deliveries).toEqual([]);
    const StoredRequest = Schema.Struct({
      path: Schema.String,
      headers: Schema.Record(Schema.String, Schema.String),
      body: Schema.String,
    });
    const stored = yield* dh.json(StoredRequest, "requests", "get", answer.id);
    expect(stored.path).toBe("/unrouted");
    expect(stored.headers["content-type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    expect(Buffer.from(stored.body, "base64").toString("utf8")).toBe(payload);
    const plain = yield* dh.run("send", "unrouted", "-d", "{}");
    expect(plain.code).toBe(0);
    expect(plain.stdout).toContain("Deliveries  none (unrouted is not routed)");
  }),
  { timeout: 90_000 },
);

journey(
  "dh tail, in text and with --json, prints each attempt at a failing delivery before the one it fails with, and the issue it opens, resolved when the app answers again",
  Effect.gen(function* () {
    const { acme, receiver, dh } = yield* routed;
    yield* acme.script(receiver, { status: 500 });
    const tail = yield* tailing(dh);
    const jsonTail = yield* tailing(dh, "--json");

    const answer = yield* dh.json(Accepted.Accepted, "send", "stripe");
    const [deliveryId = ""] = answer.deliveries;

    // In text: one line for each attempt but the last, with when the next
    // is, all before the delivery's last line; and the issue its first
    // failure opened, on a line of its own.
    yield* tail.line(
      new RegExp(
        `<--  ${deliveryId}  failed     500  app \\(.+\\)  for ${answer.id}$`,
      ),
      "45 seconds",
    );
    yield* tail.line(
      new RegExp(`!! +iss_\\w+  issue opened +app  500  by ${deliveryId}$`),
      "15 seconds",
    );
    const lines = (yield* tail.outputOf("stdout"))
      .split("\n")
      .filter((line) => line.includes(`<--  ${deliveryId}`));
    expect(lines).toHaveLength(attemptsUntilFailed);
    Array.from({ length: attemptsUntilFailed - 1 }, (_, index) => {
      expect(lines[index]).toMatch(
        new RegExp(
          `<--  ${deliveryId}  retrying   500  app \\(.+\\)  for ${answer.id}  attempt ${index + 1} failed, next at \\d{4}-`,
        ),
      );
    });
    expect(lines.at(-1)).toContain("failed     500");

    // With --json: one event per line, the same story.
    yield* jsonTail.line(
      new RegExp(`"Settled".*"${deliveryId}"`),
      "45 seconds",
    );
    const all = (yield* jsonTail.outputOf("stdout"))
      .split("\n")
      .filter((line) => line !== "");
    const settledAt = all.findIndex(
      (line) => line.includes('"Settled"') && line.includes(deliveryId),
    );
    const events = yield* Effect.forEach(all.slice(0, settledAt + 1), (line) =>
      Schema.decodeUnknownEffect(TailLine)(line),
    );
    // Decoding keeps only the fields named above, so they compare whole:
    // the request, each attempt that was retried, the issue the first
    // failure opened after it, then the outcome.
    const retrying = Array.from(
      { length: attemptsUntilFailed - 1 },
      (_, index) => ({
        _tag: "Retrying" as const,
        delivery: {
          id: deliveryId,
          requestId: answer.id,
          status: "pending",
          responseStatus: 500,
          attemptCount: index + 1,
        },
      }),
    );
    expect(events).toEqual([
      { _tag: "Received", request: { id: answer.id, path: "/stripe" } },
      ...retrying.slice(0, 1),
      { _tag: "IssueOpened", destination: "app", kind: "500", deliveryId },
      ...retrying.slice(1),
      {
        _tag: "Settled",
        delivery: {
          id: deliveryId,
          requestId: answer.id,
          status: "failed",
          responseStatus: 500,
          attemptCount: attemptsUntilFailed,
        },
      },
    ]);

    // The app answers again: the next delivery resolves the issue.
    yield* acme.script(receiver, { status: 200 });
    const answered = yield* dh.json(Accepted.Accepted, "send", "stripe");
    const [delivered = ""] = answered.deliveries;
    yield* tail.line(
      new RegExp(
        `ok +iss_\\w+  issue resolved  app  500  by ${delivered}, delivered  after ${attemptsUntilFailed} attempts, 1 delivery$`,
      ),
      "30 seconds",
    );
    yield* jsonTail.line(/"IssueResolved"/, "30 seconds");
  }),
  { timeout: 120_000 },
);
