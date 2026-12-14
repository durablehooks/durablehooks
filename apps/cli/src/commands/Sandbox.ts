/** Reproduce a webhook problem against isolated examples. A check gets a
 * disposable reader of its own and never opens the developer's inbox. */
import { Pair, pairPath } from "@durablehooks/api/GuestInbox";
import * as Trial from "@durablehooks/api/Sandbox";
import { Console, Effect, Schema } from "effect";
import { Argument, Command } from "effect/cli";
import { HttpClientRequest } from "effect/http";
import { problem } from "../CommandResult.ts";
import { dh, show, target } from "../Dh.ts";
import { workspaceReader, provision, request } from "../GuestInbox.ts";

const scenarios = {
  recovery: ["receive", "replay"],
  duplicates: ["receive", "replay", "replay", "unprotect", "replay"],
  signature: ["receive", "tamper"],
  send: ["send"],
  check: ["receive", "replay", "replay", "tamper", "send"],
} as const satisfies Record<string, ReadonlyArray<Trial.Action>>;
const Scenario = Schema.Literals([
  "pair",
  "status",
  "receive",
  "replay",
  "publish",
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
    if (
      scenario === "pair" ||
      scenario === "status" ||
      scenario === "receive" ||
      scenario === "replay" ||
      scenario === "publish"
    ) {
      if (scenario === "pair" && ((yield* dh).json || !process.stdout.isTTY))
        return yield* problem(
          "Run dh sandbox pair in an interactive terminal without --json.",
        );
      const token = yield* workspaceReader(api.url);
      if (scenario === "pair") {
        const response = yield* request(
          HttpClientRequest.post(api.url + pairPath).pipe(
            HttpClientRequest.bearerToken(token),
          ),
        );
        if (response.status !== 200)
          return yield* problem("Could not pair this workspace.");
        const pair = yield* Schema.decodeUnknownEffect(Pair)(
          yield* response.json,
        );
        yield* Console.log(
          "Paste into your own workspace under CLI & agents. This gives access to private requests. Expires in five minutes.\n" +
            pair.code,
        );
        return;
      }
      const call = Effect.fnUntraced(function* (
        action: Trial.Action,
        revision: number,
      ) {
        const response = yield* request(
          HttpClientRequest.post(api.url + Trial.path).pipe(
            HttpClientRequest.bearerToken(token),
            HttpClientRequest.setHeaders({
              "x-sandbox-action": action,
              "x-sandbox-revision": String(revision),
            }),
          ),
        );
        if (response.status !== 200)
          return yield* problem(
            "Workspace request failed (HTTP " +
              response.status +
              "). Check status before retrying.",
          );
        return yield* Schema.decodeUnknownEffect(Trial.State)(
          yield* response.json,
        );
      });
      const before = yield* call("status", 0);
      const result =
        scenario === "status"
          ? before
          : yield* call(
              scenario === "publish" ? "send" : scenario,
              before.revision,
            );
      const { config: _, ...safe } = result;
      const { config: _schema, ...fields } = Trial.State.fields;
      yield* show(Schema.Struct(fields), safe, (r) =>
        [
          "Workspace revision " + r.revision,
          ...r.attempts.map(
            (a) => a.app + " · " + a.status + " · " + a.outcome,
          ),
        ].join("\n"),
      );
      return;
    }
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
