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
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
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
