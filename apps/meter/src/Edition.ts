/** Attach subscription terms when the hosted meter settles usage. */
import { Effect, Layer } from "effect";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import { UsageDatabase } from "@durablehooks/d1/UsageDatabase";
import * as LedgerRepositoryD1 from "@durablehooks/d1/LedgerRepositoryD1";
import * as OwnersD1 from "@durablehooks/d1/OwnersD1";
import { Plans } from "@durablehooks/billing/application/Plans";
import * as BillingSettings from "@durablehooks/billing/domain/BillingSettings";
import * as WorkspacePlanRepositoryD1 from "@durablehooks/d1/WorkspacePlanRepositoryD1";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import * as Subscriptions from "@durablehooks/d1/Subscriptions";
import * as Terms from "./Terms.ts";
export const terms = (
  control: ControlDatabase["Service"],
  usage: UsageDatabase["Service"],
  signIn: boolean,
) =>
  Effect.gen(function* () {
    // Read here, so Alchemy binds both to the deployed Worker.
    const billing = yield* BillingSettings.enabled;
    const catalog = yield* BillingSettings.catalog;
    // Built here, once per isolate.
    const { reads, plans } = yield* Effect.all({
      reads: UsageReads,
      plans: Plans,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          UsageReads.layer,
          Plans.layer(catalog).pipe(
            Layer.provide(WorkspacePlanRepositoryD1.layer),
          ),
        ).pipe(
          Layer.provide(LedgerRepositoryD1.layer),
          Layer.provide(OwnersD1.layerFor(signIn)),
          Layer.provide(Layer.succeed(UsageDatabase, usage)),
          Layer.provide(Layer.succeed(ControlDatabase, control)),
        ),
      ),
    );

    return Terms.make({
      enabled: billing,
      ownersOf: reads.ownersOf,
      workspaces: reads.workspaces,
      plansOf: plans.ofMany,
      accounts: Subscriptions.make(control).list,
      catalog,
    });
  });
