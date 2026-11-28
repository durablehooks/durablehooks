/**
 * A developer connects their machine to an environment with `dh listen`,
 * and the webhooks routed `via: "listen"` reach their app through it.
 *
 * The documented promises (docs/relay.md, sections 1 to 3, 5 and 7):
 * - `dh listen --local` means against the local stack what it means against
 *   a hosted one. It says on stderr which environment and API it is
 *   listening to, and as which machine; stdout is kept for results.
 * - `dh listener --json` prints the API's encoding of who is listening: the
 *   machine's name, the principal that connected, and whether it is online.
 * - Ctrl-C closes the socket cleanly and exits 0; the environment then has
 *   nobody listening.
 * - A destination with `via: "listen"` is sent by the machine running
 *   `dh listen`, to its URL from there: the webhook arrives at the app, and
 *   `dh deliveries` shows it delivered. Stdout has one line per delivery
 *   once it is settled; with `--json`, the outcome it reported.
 * - One posted while `dh listen` was stopped waits, and arrives when it
 *   starts.
 * - `dh listen` sends only to its own machine unless told `--allow-host`;
 *   anything else fails as unreachable, saying the host and the flag.
 * - With nothing in the routing for it, it says so, and listens anyway.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** `dh deliveries get --json`: a delivery and its attempts. */
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({
    status: Schema.String,
    via: Schema.String,
    responseStatus: Schema.NullOr(Schema.Number),
  }),
  attempts: Schema.Array(
    Schema.Struct({
      outcome: Schema.Struct({
        _tag: Schema.String,
        reason: Schema.optionalKey(Schema.String),
      }),
    }),
  ),
});

/** What ingest answers a sender. */
const Accepted = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, deliveries: Schema.Array(Schema.String) }),
);

/** One line of `dh listen --json`: the outcome it reported. */
const Reported = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.Literal("Outcome"),
    deliveryId: Schema.String,
    durationMillis: Schema.Number,
    outcome: Schema.Struct({ _tag: Schema.String, status: Schema.Number }),
  }),
);

/**
 * A fresh environment whose source `stripe` goes `via: "listen"` to `url`,
 * applied from a config file, and a way to post to it.
 */
const listenedTo = (url: string) =>
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url, via: "listen" } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    const applied = yield* dh.run("apply");
    expect(applied.code).toBe(0);
    const post = (json: unknown) =>
      Effect.gen(function* () {
        const emitted = yield* acme.emit({
          to: `${open.ingestUrl}/in/${environment}/stripe`,
          json,
        });
        const [answer] = emitted.answers;
        expect(answer).toMatchObject({ status: 200 });
        const accepted = yield* Schema.decodeUnknownEffect(Accepted)(
          answer !== undefined && "body" in answer ? answer.body : "",
        );
        const [deliveryId] = accepted.deliveries;
        if (deliveryId === undefined) {
          return yield* Effect.die(new Error("no delivery was created"));
        }
        return deliveryId;
      });
    const delivery = (deliveryId: string) =>
      dh.json(DeliveryDetail, "deliveries", "get", deliveryId);
    return { dh, acme, post, delivery };
  });

/** Starts `dh listen --local` and waits until it is listening. */
const startListening = (dh: Dh.Dh, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const process = yield* dh.start("listen", "--local", ...args);
    yield* process.line(/^Listening to /, "30 seconds");
    return process;
  });

const Presence = Schema.Struct({
  listening: Schema.NullOr(
    Schema.Struct({
      listener: Schema.String,
      machine: Schema.String,
      principal: Schema.Struct({ _tag: Schema.String }),
      connectedAt: Schema.String,
      heardAt: Schema.String,
      online: Schema.Boolean,
    }),
  ),
});

journey(
  "dh listen says it is listening, dh listener shows the machine online, and nobody once it stops",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });
    const machine = `box-${yield* Names.word(6)}`;

    expect((yield* dh.json(Presence, "listener")).listening).toBeNull();

    const listening = yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* dh.start("listen", "--local", "--name", machine);
        const [said] = yield* process.line(/^Listening to .*$/, "30 seconds");
        expect(said).toBe(
          `Listening to ${environment}, at ${open.apiUrl}, as ${machine}. Press Ctrl-C to stop.`,
        );
        // Nothing is routed to it, and it says so, but listens anyway.
        expect(yield* process.outputOf("stderr")).toContain(
          "No destination in this environment's routing goes via dh listen, so nothing will be sent here.",
        );
        const shown = yield* dh.json(Presence, "listener");
        expect(shown.listening).toMatchObject({
          machine,
          principal: { _tag: "Anyone" },
          online: true,
        });
        expect(yield* process.outputOf("stdout")).toBe("");
        return process;
        // Leaving the scope sends SIGINT, as Ctrl-C does.
      }),
    );
    expect(yield* listening.exited).toBe(0);
    expect(yield* listening.outputOf("stderr")).toContain("Stopped listening.");

    const after = yield* eventually(
      Effect.flatMap(dh.json(Presence, "listener"), (shown) =>
        holds("nobody listening", shown, (value) => value.listening === null),
      ),
      { what: "the listener went away", within: "10 seconds" },
    );
    expect(after.listening).toBeNull();
    const told = yield* dh.run("listener");
    expect(told.stdout).toContain("Nobody is listening to this environment.");
  }),
  { timeout: 60_000 },
);

journey(
  "a webhook for a destination via dh listen arrives at the app through it, and dh deliveries shows it delivered",
  Effect.gen(function* () {
    const acmeUrl = (yield* Acme).url;
    const receiver = yield* Names.receiver("listen");
    const { dh, acme, post, delivery } = yield* listenedTo(
      `${acmeUrl}/hooks/${receiver}`,
    );

    const listening = yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* startListening(dh);
        expect(yield* process.outputOf("stderr")).not.toContain(
          "No destination",
        );
        const deliveryId = yield* post({ type: "payment_intent.succeeded" });

        const arrived = yield* acme.received(receiver, {
          wait: 1,
          timeout: 30_000,
        });
        expect(arrived.requests).toHaveLength(1);
        const [request] = arrived.requests;
        expect(request?.method).toBe("POST");
        expect(request?.headers["x-durablehooks-delivery-id"]).toBe(deliveryId);
        expect(
          JSON.parse(Buffer.from(request!.bodyBase64, "base64").toString()),
        ).toEqual({ type: "payment_intent.succeeded" });

        const [line] = yield* process.line(
          new RegExp(`^${deliveryId} .*$`),
          "30 seconds",
        );
        expect(line).toMatch(
          new RegExp(
            `^${deliveryId}  delivered +\\d+ms  ${acmeUrl}/hooks/${receiver}  200  `,
          ),
        );
        const shown = yield* eventually(
          Effect.flatMap(delivery(deliveryId), (detail) =>
            holds(
              "delivered",
              detail,
              (d) => d.delivery.status === "delivered",
            ),
          ),
          { what: "the delivery settled", within: "10 seconds" },
        );
        expect(shown.delivery).toMatchObject({
          via: "listen",
          responseStatus: 200,
        });
        expect(shown.attempts).toHaveLength(1);
        return process;
      }),
    );
    expect(yield* listening.exited).toBe(0);
  }),
  { timeout: 90_000 },
);

journey(
  "a webhook posted while dh listen was stopped arrives when it starts, and --json prints the outcome",
  Effect.gen(function* () {
    const acmeUrl = (yield* Acme).url;
    const receiver = yield* Names.receiver("later");
    const { dh, acme, post, delivery } = yield* listenedTo(
      `${acmeUrl}/hooks/${receiver}`,
    );

    // Nobody is listening: it is stored, and waits.
    const deliveryId = yield* post({ sent: "while away" });
    expect((yield* delivery(deliveryId)).delivery.status).toBe("pending");
    expect((yield* acme.received(receiver, { wait: 0 })).requests).toHaveLength(
      0,
    );

    const listening = yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* startListening(dh, "--json");
        const arrived = yield* acme.received(receiver, {
          wait: 1,
          timeout: 30_000,
        });
        expect(arrived.requests[0]?.headers["x-durablehooks-delivery-id"]).toBe(
          deliveryId,
        );
        const [line] = yield* process.line(/^\{.*$/, "30 seconds");
        const reported = yield* Schema.decodeUnknownEffect(Reported)(line);
        expect(reported).toMatchObject({
          deliveryId,
          outcome: { _tag: "Responded", status: 200 },
        });
        yield* eventually(
          Effect.flatMap(delivery(deliveryId), (detail) =>
            holds(
              "delivered",
              detail,
              (d) => d.delivery.status === "delivered",
            ),
          ),
          { what: "the delivery settled", within: "10 seconds" },
        );
        return process;
      }),
    );
    expect(yield* listening.exited).toBe(0);
    // Stdout is the result alone: one JSON document per delivery.
    expect(
      (yield* listening.outputOf("stdout")).trim().split("\n"),
    ).toHaveLength(1);
  }),
  { timeout: 90_000 },
);

journey(
  "a destination that is not this machine is refused, saying why, and sent with --allow-host",
  Effect.gen(function* () {
    // 0.0.0.0 reaches Acme on this machine, but is not a loopback name.
    const port = new URL((yield* Acme).url).port;
    const receiver = yield* Names.receiver("elsewhere");
    const url = `http://0.0.0.0:${port}/hooks/${receiver}`;
    const { dh, acme, post, delivery } = yield* listenedTo(url);
    const reason =
      "dh listen sends only to this machine, and 0.0.0.0 is not it. Start dh listen with --allow-host 0.0.0.0 to send there.";

    const refused = yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* startListening(dh);
        const deliveryId = yield* post({ n: 1 });
        const [line] = yield* process.line(
          new RegExp(`^${deliveryId} .*$`),
          "30 seconds",
        );
        expect(line).toBe(
          `${deliveryId}  failed         0ms  ${url}  unreachable: ${reason}`,
        );
        const detail = yield* eventually(
          Effect.flatMap(delivery(deliveryId), (found) =>
            holds("failed", found, (d) => d.delivery.status === "failed"),
          ),
          { what: "the delivery settled", within: "10 seconds" },
        );
        expect(detail.attempts).toEqual([
          { outcome: { _tag: "Unreachable", reason } },
        ]);
        return process;
      }),
    );
    expect(yield* refused.exited).toBe(0);
    expect((yield* acme.received(receiver, { wait: 0 })).requests).toHaveLength(
      0,
    );

    const allowed = yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* startListening(dh, "--allow-host", "0.0.0.0");
        const deliveryId = yield* post({ n: 2 });
        const arrived = yield* acme.received(receiver, {
          wait: 1,
          timeout: 30_000,
        });
        expect(arrived.requests[0]?.headers["x-durablehooks-delivery-id"]).toBe(
          deliveryId,
        );
        yield* process.line(
          new RegExp(`^${deliveryId}  delivered `),
          "30 seconds",
        );
        return process;
      }),
    );
    expect(yield* allowed.exited).toBe(0);
  }),
  { timeout: 90_000 },
);
