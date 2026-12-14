/** Only fixed labels cross this queue. Public Workers cannot read the ledger
 * and a slow analytics consumer cannot hold up a page or a connection. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as McpMetrics from "@durablehooks/notices/domain/McpMetrics";
import { RuntimeContext } from "alchemy";
import { Config, Effect, Schema } from "effect";

// The hosted workflow supplies the same public project token for both
// paths. A local queue test can enable counts without changing shared assets.
export const project = Config.String("DURABLEHOOKS_POSTHOG_SERVER_KEY").pipe(
  Config.withDefault(""),
  Config.map((key) => key.trim()),
);
export const queue = Cloudflare.Queues.Queue("ProductCountsEu", {
  jurisdiction: "eu",
});
export const Label = Schema.Literals([
  "page requests",
  "connections created",
  ...McpMetrics.labels,
]);
export type Label = typeof Label.Type;

export const bind = Effect.gen(function* () {
  if (!(yield* project)) return (_label: Label) => Effect.void;
  const writer = yield* Cloudflare.Queues.WriteQueue(queue);
  return (label: Label) =>
    Cloudflare.waitUntil(
      writer
        .send(label)
        .pipe(
          Effect.catchCause(() => Effect.logWarning("Product count dropped")),
        ),
    ).pipe(
      Effect.provide(RuntimeContext.phantom),
      Effect.catchCause(() => Effect.void),
    );
});
