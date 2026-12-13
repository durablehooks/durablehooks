/** Read-only checks. A local diagnosis must not resolve a hosted credential. */
import { Effect, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import * as Dev from "../Development.ts";
import { clientAt, target, environmentOf, show, sessionEnded } from "../Dh.ts";
import { applyWarnings } from "../SourcesFormat.ts";

const Report = Schema.Struct({
  target: Schema.String,
  ready: Schema.Boolean,
  checks: Schema.Array(Schema.String),
});
const report = (target: string, checks: readonly string[], ready: boolean) => {
  if (!ready) process.exitCode = 1;
  return show(Report, { target, checks, ready }, (r) =>
    [r.target, ...r.checks, r.ready ? "Ready" : "Needs attention"].join("\n"),
  );
};
export const doctor = Command.make(
  "doctor",
  {
    dev: Flag.Boolean("dev").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Check only the local development session and signing keys",
      ),
    ),
  },
  Effect.fn(function* ({ dev }) {
    if (dev) {
      const { targets } = yield* Dev.status;
      return yield* report(
        "Local development",
        targets.map(
          (t) =>
            t.source +
            " · " +
            (t.preset ?? "unsigned") +
            " · key " +
            t.signingKey,
        ),
        targets.every(
          (t) => t.signingKey === "none" || t.signingKey === "ready",
        ),
      );
    }
    const where = yield* target;
    const environmentId = yield* environmentOf(where);
    const api = yield* clientAt(where);
    const params = { environmentId };
    const applied = yield* api.routing.get({ params });
    const warnings = applyWarnings(yield* api.sources.list({ params }));
    const count = Object.keys(applied.definition.destinations).length;
    return yield* report(
      where.api.url + " · " + environmentId,
      [
        "Routing v" +
          applied.version +
          " · " +
          count +
          (count === 1 ? " destination" : " destinations"),
        ...(count ? [] : ["No destinations. Review dh apply --preview."]),
        ...warnings,
      ],
      count > 0 && warnings.length === 0,
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Check routing access and verification readiness without sending webhooks",
  ),
);
