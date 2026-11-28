/**
 * An owner connects their machine to a hosted environment with `dh listen`.
 *
 * The documented promises (docs/relay.md, sections 4 and 5):
 * - `dh listen` connects with the credential every command uses (here the
 *   session `dh login` stored), and says on stderr which environment and
 *   API it is listening to, and as which machine.
 * - `dh listener --json` shows that machine online, listening as the person
 *   who signed in.
 * - Once `dh listen` is stopped, nobody is listening.
 * - With a key for another environment it is refused, as every command is,
 *   and does not start listening.
 * - A webhook sent to the environment's ingest address, for a destination
 *   that goes `via: "listen"`, arrives at the owner's app through their
 *   `dh listen`, and `dh deliveries` shows it delivered; one sent while
 *   `dh listen` was stopped arrives when it starts again (sections 2, 3).
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

const Presence = Schema.Struct({
  listening: Schema.NullOr(
    Schema.Struct({
      machine: Schema.String,
      principal: Schema.Struct({ _tag: Schema.String }),
      online: Schema.Boolean,
    }),
  ),
});

const Issued = Schema.Struct({ secret: Schema.String });

const Accepted = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, deliveries: Schema.Array(Schema.String) }),
);
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({ status: Schema.String, via: Schema.String }),
  attempts: Schema.Array(Schema.Unknown),
});

journey(
  "dh listen connects a signed-in owner's machine, and nobody listens once it stops",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { environment, cli } = yield* owner;
    const place = yield* environment("listen");
    const dh = yield* cli({ environment: place });
    const machine = `laptop-${yield* Names.word(6)}`;

    const listening = yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* dh.start("listen", "--name", machine);
        const [said] = yield* process.line(/^Listening to .*$/, "30 seconds");
        expect(said).toBe(
          `Listening to ${place.name} (${place.id}), at ${hosted.apiUrl}, as ${machine}. Press Ctrl-C to stop.`,
        );
        expect((yield* dh.json(Presence, "listener")).listening).toEqual({
          machine,
          principal: { _tag: "SignedInUser" },
          online: true,
        });
        return process;
      }),
    );
    expect(yield* listening.exited).toBe(0);

    yield* eventually(
      Effect.flatMap(dh.json(Presence, "listener"), (shown) =>
        holds("nobody listening", shown, (value) => value.listening === null),
      ),
      { what: "the listener went away", within: "10 seconds" },
    );
  }),
  { timeout: 60_000 },
);

journey(
  "dh listen with another environment's key is refused, and never listens",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { environment, cli } = yield* owner;
    const dh = yield* cli();
    const [mine, other] = yield* Effect.all([
      environment("listen-mine"),
      environment("listen-other"),
    ]);
    const issued = yield* dh.json(
      Issued,
      "-e",
      other.id,
      "keys",
      "create",
      "x",
    );
    const program = yield* Dh.make({
      local: yield* OpenStack,
      env: {
        DURABLEHOOKS_API_URL: hosted.apiUrl,
        DURABLEHOOKS_API_KEY: issued.secret,
        DURABLEHOOKS_ENVIRONMENT: mine.id,
      },
    });
    const refused = yield* program.run("listen");
    expect(refused.code).toBe(1);
    expect(refused.stderr.trim()).toBe(
      "You do not have access to this environment.",
    );
    expect(
      (yield* dh.json(Presence, "-e", mine.id, "listener")).listening,
    ).toBeNull();
  }),
  { timeout: 60_000 },
);

journey(
  "a webhook to a hosted environment arrives at the owner's app through dh listen, and one sent while it was stopped arrives when it starts",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const { environment, ingest, cli } = yield* owner;
    const place = yield* environment("listen-deliver");
    const dh = yield* cli({ environment: place });
    const receiver = yield* Names.receiver("laptop");
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url: acme.hook(receiver), via: "listen" } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);

    const send = Effect.gen(function* () {
      const emitted = yield* acme.emitStripe({ to: `${ingest(place)}/stripe` });
      const [answer] = emitted.answers;
      const accepted = yield* Schema.decodeUnknownEffect(Accepted)(
        answer !== undefined && "body" in answer ? answer.body : "",
      );
      const [deliveryId] = accepted.deliveries;
      if (deliveryId === undefined) {
        return yield* Effect.die(new Error("no delivery was created"));
      }
      return deliveryId;
    });
    const delivered = (deliveryId: string) =>
      eventually(
        Effect.flatMap(
          dh.json(DeliveryDetail, "deliveries", "get", deliveryId),
          (detail) =>
            holds(
              "delivered",
              detail,
              (d) => d.delivery.status === "delivered",
            ),
        ),
        { what: "the delivery settled", within: "15 seconds" },
      );
    /**
     * Runs `dh listen` until `deliveryId` has reached the app, the
     * `arrivals`th request the receiver has been sent.
     */
    const listenUntil = (
      deliveryId: Effect.Effect<string, unknown>,
      arrivals: number,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const process = yield* dh.start("listen");
          yield* process.line(/^Listening to /, "30 seconds");
          const id = yield* deliveryId;
          const arrived = yield* acme.received(receiver, {
            wait: arrivals,
            timeout: 30_000,
          });
          expect(arrived.requests).toHaveLength(arrivals);
          expect(
            arrived.requests.map(
              (request) => request.headers["x-durablehooks-delivery-id"],
            ),
          ).toContain(id);
          yield* process.line(new RegExp(`^${id}  delivered `), "30 seconds");
          return { process, id };
        }),
      );

    const first = yield* listenUntil(send, 1);
    expect(yield* first.process.exited).toBe(0);
    expect((yield* delivered(first.id)).delivery.via).toBe("listen");

    const whileAway = yield* send;
    const second = yield* listenUntil(Effect.succeed(whileAway), 2);
    expect(yield* second.process.exited).toBe(0);
    expect((yield* delivered(whileAway)).attempts).toHaveLength(1);
  }),
  { timeout: 90_000 },
);
