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
 * The stacks these journeys run on retry twice, a second apart
 * (`DURABLEHOOKS_RETRY_SECONDS`), so an app that answers 500 is tried
 * `attemptsUntilFailed` times, three, and the delivery fails in seconds.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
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

/** `dh deliveries get --json`: only whether the delivery has settled. */
const Settling = Schema.Struct({
  delivery: Schema.Struct({ status: Schema.String }),
});

/** `dh tail`, started and watching. */
const tailing = (dh: Dh.Dh, ...flags: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const tail = yield* dh.start("tail", ...flags);
    yield* tail.line(/^Watching .+ Press Ctrl-C to stop\.$/, "15 seconds");
    return tail;
  });

journey(
  "dh send delivers a test event to the app, and dh tail shows it arrive and settle",
  Effect.gen(function* () {
    const { open, acme, environment, receiver, dh } = yield* routed;
    const tail = yield* tailing(dh);

    const sent = yield* dh.run("send", "stripe", "-H", "X-Tag: tried");
    expect(sent.code).toBe(0);
    expect(sent.stderr).toBe(
      `Sent to ${open.ingestUrl}/in/${environment}/stripe.\n`,
    );
    const [, requestId = ""] =
      /^Received as (req_\w+), with 1 delivery:$/m.exec(sent.stdout) ?? [];
    const [, deliveryId = ""] = /^ {2}(dlv_\w+)$/m.exec(sent.stdout) ?? [];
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
  }),
  { timeout: 90_000 },
);

journey(
  "dh send -d @file sends the file as it is, and --json prints what ingest answered",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });
    const body = "hello=world&n=1";
    const path = yield* dh.write("payload.txt", body);

    // A source nothing is connected to: stored, sent nowhere.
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
    expect(Buffer.from(stored.body, "base64").toString("utf8")).toBe(body);

    const plain = yield* dh.run("send", "unrouted", "-d", "{}");
    expect(plain.code).toBe(0);
    expect(plain.stdout).toContain(
      "No connection sends unrouted anywhere: it is stored and sent nowhere.",
    );
  }),
);

journey(
  "dh tail prints each attempt at a failing delivery that will be retried, before the line it fails with",
  Effect.gen(function* () {
    const { acme, receiver, dh } = yield* routed;
    yield* acme.script(receiver, { status: 500 });
    const tail = yield* tailing(dh);

    const answer = yield* dh.json(Accepted.Accepted, "send", "stripe");
    const [deliveryId = ""] = answer.deliveries;
    yield* tail.line(
      new RegExp(
        `<--  ${deliveryId}  failed     500  app \\(.+\\)  for ${answer.id}$`,
      ),
      "45 seconds",
    );

    // One line for each attempt but the last, with when the next is, and
    // all of them before the delivery's last line. (The issue its first
    // failure opened names it too, on a line of its own.)
    const lines = (yield* tail.outputOf("stdout"))
      .split("\n")
      .filter((line) => line.includes(`<--  ${deliveryId}`));
    const retried = Array.from(
      { length: attemptsUntilFailed - 1 },
      (_, index) =>
        new RegExp(
          `<--  ${deliveryId}  retrying   500  app \\(.+\\)  for ${answer.id}  attempt ${index + 1} failed, next at \\d{4}-`,
        ),
    );
    expect(lines).toHaveLength(attemptsUntilFailed);
    retried.forEach((pattern, index) => {
      expect(lines[index]).toMatch(pattern);
    });
    expect(lines.at(-1)).toContain("failed     500");
  }),
  { timeout: 90_000 },
);

journey(
  "dh tail --json prints one event per line, a failed delivery among them",
  Effect.gen(function* () {
    const { acme, receiver, dh } = yield* routed;
    yield* acme.script(receiver, { status: 500 });
    const tail = yield* tailing(dh, "--json");

    const answer = yield* dh.json(Accepted.Accepted, "send", "stripe");
    const [deliveryId = ""] = answer.deliveries;
    yield* tail.line(new RegExp(`"Settled".*"${deliveryId}"`), "45 seconds");

    const lines = (yield* tail.outputOf("stdout"))
      .split("\n")
      .filter((line) => line !== "");
    const events = yield* Effect.forEach(lines, (line) =>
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
  }),
  { timeout: 90_000 },
);

journey(
  "dh tail shows nothing that was there before it started",
  Effect.gen(function* () {
    const { dh } = yield* routed;
    const before = yield* dh.json(Accepted.Accepted, "send", "stripe");
    // Its delivery is sent after it is stored. Until that has settled it is
    // not yet "before": an attempt made once `dh tail` watches is news, and
    // is rightly printed, with the request it is for.
    const [delivery = ""] = before.deliveries;
    yield* eventually(
      Effect.flatMap(
        dh.json(Settling, "deliveries", "get", delivery),
        (found) =>
          holds(
            "the earlier delivery to be settled",
            found,
            (shown) => shown.delivery.status !== "pending",
          ),
      ),
      { what: "the earlier delivery to be settled", within: "30 seconds" },
    );
    const tail = yield* tailing(dh);
    const after = yield* dh.json(Accepted.Accepted, "send", "stripe");
    yield* tail.line(new RegExp(`-->  ${after.id}`), "15 seconds");
    // The earlier request is not shown. Its delivery may still be: the
    // dispatcher can settle it after the tail started, and that is new.
    expect(yield* tail.outputOf("stdout")).not.toContain(`-->  ${before.id}`);
  }),
);

journey(
  "dh tail shows a delivery a machine sends through dh listen settle",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver("machine");
    const dh = yield* Dh.make({ local: open, environment });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url: acme.hook(receiver), via: "listen" } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    const listen = yield* dh.start("listen", "--local");
    yield* listen.line(/^Listening to /, "30 seconds");
    const tail = yield* tailing(dh);

    const answer = yield* dh.json(Accepted.Accepted, "send", "stripe");
    const [deliveryId = ""] = answer.deliveries;
    yield* tail.line(
      new RegExp(`-->  ${answer.id}  POST +/stripe  `),
      "15 seconds",
    );
    yield* tail.line(
      new RegExp(
        `<--  ${deliveryId}  delivered  200  app \\(.+\\)  for ${answer.id}$`,
      ),
      "30 seconds",
    );
  }),
  { timeout: 90_000 },
);

journey(
  "dh tail prints an issue opening when the app starts failing, and resolved when it answers again",
  Effect.gen(function* () {
    const { acme, receiver, dh } = yield* routed;
    yield* acme.script(receiver, { status: 503 });
    const tail = yield* tailing(dh);

    const failing = yield* dh.json(Accepted.Accepted, "send", "stripe");
    const [failed = ""] = failing.deliveries;
    yield* tail.line(
      new RegExp(`!! +iss_\\w+  issue opened +app  503  by ${failed}$`),
      "30 seconds",
    );
    // Its retries used up: nothing left that could resolve it.
    yield* tail.line(new RegExp(`<--  ${failed}  failed `), "45 seconds");

    yield* acme.script(receiver, { status: 200 });
    const answered = yield* dh.json(Accepted.Accepted, "send", "stripe");
    const [delivered = ""] = answered.deliveries;
    yield* tail.line(
      new RegExp(
        `ok +iss_\\w+  issue resolved  app  503  by ${delivered}, delivered  after ${attemptsUntilFailed} attempts, 1 delivery$`,
      ),
      "30 seconds",
    );
  }),
  { timeout: 120_000 },
);
