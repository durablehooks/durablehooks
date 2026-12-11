/**
 * The two settings of billing, read in one place by every Worker that
 * needs them (the meter now, the API Worker next), in its outer Effect,
 * where Alchemy binds what is read to the deployed Worker:
 *
 * - `DURABLEHOOKS_BILLING`: whether plans are enforced at all. Off by
 *   default, and off whatever it says with sign-in off
 *   (`DURABLEHOOKS_AUTH=false`), since then there are no workspaces to
 *   have a plan. Off, every environment is told the terms of no plan.
 * - `DURABLEHOOKS_FREE_ALLOWANCE`: Free's allowance in place of the
 *   plan's, a positive whole number, so a test can pass it with a handful
 *   of webhooks. For a local stack only: `alchemy.run.ts` refuses it on a
 *   deployed stage.
 */
import { Config, Option, Schema } from "effect";
import { Catalog } from "./Plan.ts";

/** The variable billing is switched on by. */
export const billingSetting = "DURABLEHOOKS_BILLING";

/** The variable a local stack's Free allowance is set by. */
export const freeAllowanceSetting = "DURABLEHOOKS_FREE_ALLOWANCE";

/** Whether billing is on: asked for, and with sign-in on. */
export const enabled: Config.Config<boolean> = Config.all({
  billing: Config.Boolean(billingSetting).pipe(Config.withDefault(false)),
  signIn: Config.Boolean("DURABLEHOOKS_AUTH").pipe(Config.withDefault(true)),
}).pipe(Config.map(({ billing, signIn }) => billing && signIn));

/** A positive whole number, as a variable holds one. */
const AllowanceFromString = Schema.NumberFromString.pipe(
  Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
);

/** Free's allowance on this stack, if it sets one. */
export const freeAllowance: Config.Config<Option.Option<number>> =
  Config.schema(AllowanceFromString, freeAllowanceSetting).pipe(Config.option);

/** The plans on this stack: as sold, or with Free's allowance replaced. */
export const catalog: Config.Config<Catalog> = freeAllowance.pipe(
  Config.map((allowance) =>
    Catalog.make({ freeAllowance: Option.getOrUndefined(allowance) }),
  ),
);
