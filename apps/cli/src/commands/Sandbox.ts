/** Reproduce a webhook problem against isolated examples. A check gets a
 * disposable reader of its own and never opens the developer's inbox. */
import * as Trial from "@durablehooks/api/Sandbox";
import { Console, Effect, Schema } from "effect";
import { Argument, Command } from "effect/cli";
import { HttpClientRequest } from "effect/http";
import { problem } from "../CommandResult.ts";
import { show, target } from "../Dh.ts";
import { provision, request } from "../GuestInbox.ts";

const scenarios = {
  recovery: ["receive", "restore", "replay"],
  duplicates: ["receive", "restore", "replay", "replay", "unprotect", "replay"],
  signature: ["receive", "tamper"],
  send: ["send"],
  check: ["receive", "restore", "replay", "replay", "tamper", "send"],
} as const satisfies Record<string, ReadonlyArray<Trial.Action>>;
const Scenario = Schema.Literals([
  "check",
  "recovery",
  "duplicates",
  "signature",
  "send",
]);
const Report = Schema.Struct({
  scenario: Scenario,
  ok: Schema.Boolean,
  ...Trial.State.fields,
});
export const sandbox = Command.make(
  "sandbox",
  {
    scenario: Argument.ChoiceWithValue(
      "scenario",
      Scenario.literals.map((name) => [name, name] as const),
    ),
  },
  Effect.fn(function* ({ scenario }) {
    const { api } = yield* target;
    const { reader } = yield* provision(api.url);
    yield* Console.error("Testing example applications only on " + api.url);
    let state = Trial.initial(0);
    for (const action of scenarios[scenario]) {
      const response = yield* request(
        HttpClientRequest.post(api.url + Trial.path).pipe(
          HttpClientRequest.bearerToken(reader),
          HttpClientRequest.setHeaders({
            "x-sandbox-action": action,
            "x-sandbox-revision": String(state.revision),
          }),
        ),
      );
      if (response.status !== 200)
        return yield* problem(
          "Sandbox " + action + " failed (HTTP " + response.status + ").",
        );
      state = yield* Schema.decodeUnknownEffect(Trial.State)(
        yield* response.json,
      ).pipe(Effect.mapError(() => problem("Invalid sandbox response.")));
    }
    const billing = state.attempts.filter((a) => a.app === "Billing");
    const results = state.attempts.map((a) => a.outcome).sort();
    const expected = {
      recovery: ["Recorded", "Unavailable", "Access granted"],
      duplicates: [
        "Recorded",
        "Unavailable",
        "Access granted",
        "Duplicate ignored",
        "Access granted",
      ],
      signature: ["Recorded", "Unavailable"],
      send: ["Received"],
      check: [
        "Recorded",
        "Unavailable",
        "Access granted",
        "Duplicate ignored",
        "Received",
      ],
    }[scenario].sort();
    const ok =
      results.join() === expected.join() &&
      billing.every((a) => a.id === billing[0]?.id) &&
      state.verified === Number(scenario !== "send") &&
      state.held === Number(scenario === "signature" || scenario === "check") &&
      state.grants === expected.filter((x) => x === "Access granted").length;
    yield* show(Report, { ...state, scenario, ok }, (r) =>
      [
        ...r.attempts.map((a) => a.app + " · " + a.status + " · " + a.outcome),
        ...(r.held ? ["Tampered signature · Held"] : []),
        (ok ? "Passed" : "Failed") +
          " · " +
          r.grants +
          (r.grants === 1 ? " access grant" : " access grants"),
      ].join("\n"),
    );
    if (!ok) process.exitCode = 1;
  }),
).pipe(
  Command.withDescription(
    "Run a temporary webhook exercise against example apps without signing in",
  ),
);
