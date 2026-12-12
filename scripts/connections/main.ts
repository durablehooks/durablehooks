/** Offline connection walkthrough. Only the safe summary crosses into the terminal. */
import { Cause, Effect, Exit, Option, References } from "effect";
import { TestClock } from "effect/testing";
import { providers, run } from "./Proof.ts";
import data from "../../packages/api/src/catalogue.json" with { type: "json" };

const args = Bun.argv.slice(2);
const [name, event] = args;
const selected = providers.filter((p) => name === undefined || name === p.name);
if (name === "--list" && args.length === 1) {
  for (const p of providers) {
    console.log(
      `${p.title} · ${data[p.name].events.length} SDK events\n  Try ${p.events.join(", ")}`,
    );
  }
} else if (!selected.length || args.length > 2) {
  console.error("Usage: bun run connections:poc [--list | provider [event]]");
  process.exitCode = 1;
} else {
  console.log("Offline proof · simulated provider APIs and destination");
  for (const p of selected) {
    const exit = await Effect.runPromiseExit(
      run(p, event).pipe(
        Effect.scoped,
        Effect.provide(TestClock.layer()),
        Effect.provideService(References.MinimumLogLevel, "None"),
      ),
    );
    if (Exit.isFailure(exit)) {
      const failure = Cause.findErrorOption(exit.cause);
      const reason =
        Option.isSome(failure) && failure.value._tag === "SetupFailure"
          ? failure.value.reason
          : "Environment failed";
      console.error(
        p.title,
        "·",
        reason,
        reason === "Unsupported event"
          ? "· Run with --list"
          : "· Run bun test scripts/connections",
      );
      process.exitCode = 1;
      continue;
    }
    const r = exit.value;
    console.log(
      `\n${r.title} · ${r.event} → ${r.destination}\n  ${r.scheme} · ${r.verification}\n  ${r.responses.join(" → ")} · ${r.status} · body intact\n  Altered body held · ${r.altered.deliveries} deliveries`,
    );
  }
}
