/**
 * A developer connects their machine to an environment with `dh listen`.
 *
 * The documented promises (docs/relay.md, sections 1, 5 and 7):
 * - `dh listen --local` means against the local stack what it means against
 *   a hosted one. It says on stderr which environment and API it is
 *   listening to, and as which machine; stdout is kept for results.
 * - `dh listener --json` prints the API's encoding of who is listening: the
 *   machine's name, the principal that connected, and whether it is online.
 * - Ctrl-C closes the socket cleanly and exits 0; the environment then has
 *   nobody listening.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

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
