/**
 * Setup needs the sender's latest request and evidence of a successful
 * signature check. The server filters before pagination, so generated
 * tests cannot push either out of view. Usually the first row answers
 * both questions. When it is not verified (rejected, or not checked
 * while the source's check was removed for a while), read a few older
 * verified rows as the evidence, after it: the first stays the real
 * newest, so "Last from" never calls an unchecked request verified.
 *
 * A few, not one: the newest of them may have matched a previous secret
 * still accepted after a roll, and an older one the secret in force,
 * which is what tells a sender that stopped verifying from one that never
 * did (`SourceSetup.progress`). Bounded at `evidenceRows`; past that many
 * successes with a previous secret the page reads it as never verified,
 * the cautious side.
 */
import { RequestListPage } from "@durablehooks/api/Verdicts";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import * as WatchRules from "../domain/WatchRules.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { DeliveriesTag, VerificationTag } from "./tags.ts";

/** How many older verified rows are read as evidence. */
export const evidenceRows = 5;

export class SourceEvents extends Query.Service<SourceEvents>()(
  "sources/SourceEvents",
  {
    args: { environmentId: EnvironmentId, source: Schema.String },
    success: RequestListPage,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: WatchRules.safetyRead,
    tags: [DeliveriesTag, VerificationTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, source }) =>
        Effect.gen(function* () {
          const params = { environmentId };
          const query = { source, origin: "sender", limit: 1 } as const;
          const latest = yield* api.requests.list({ params, query });
          const first = latest.items[0];
          if (
            latest.next === null ||
            first === undefined ||
            first.verification?.status === "verified"
          ) {
            return latest;
          }
          const verified = yield* api.requests.list({
            params,
            query: {
              ...query,
              limit: evidenceRows,
              verification: "verified",
              before: latest.next,
            },
          });
          return { items: [first, ...verified.items], next: verified.next };
        }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
