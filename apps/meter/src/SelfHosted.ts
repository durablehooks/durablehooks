/** Self-hosted environments keep their configured retention and have no plan. */
import type { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import type { UsageDatabase } from "@durablehooks/d1/UsageDatabase";
import { Terms } from "@durablehooks/environment/Terms";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Effect } from "effect";

export const terms = (
  _control: ControlDatabase["Service"],
  _usage: UsageDatabase["Service"],
  _signIn: boolean,
) =>
  Effect.succeed(
    Effect.fn("Meter.unlimited")(function* (ids: ReadonlyArray<EnvironmentId>) {
      const none = Terms.none(yield* DateTime.now);
      return new Map(ids.map((id) => [id, none]));
    }),
  );
