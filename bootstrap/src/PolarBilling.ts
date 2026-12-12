/** The setup token is read by the provider, never a resource prop or
 * output. Only an explicit setup can change the live catalog. */
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { Effect, Redacted } from "effect";
import {
  type Credentials,
  inspect,
  type Send,
  SetupError,
} from "./PolarCatalog.ts";

type Props = {
  readonly organization: string;
  readonly missing: readonly string[];
};
type Secret = Redacted.Redacted<string>;
type Configured = {
  readonly organization: string;
  readonly catalog: string;
  readonly signing: Secret;
  readonly access: Secret;
};
export type PolarBilling = Resource<
  "Durablehooks.PolarBilling",
  Props,
  Configured
>;
export const PolarBilling = Resource<PolarBilling>("Durablehooks.PolarBilling");

const changed = () =>
  new SetupError({
    message:
      "Polar organization or catalog changed. Check the live account before deploying.",
  });

export const PolarBillingProvider = (
  read: Effect.Effect<Credentials | undefined, SetupError>,
  send: Send = fetch,
) =>
  Provider.succeed(PolarBilling, {
    diff: ({ news, output }) =>
      Effect.gen(function* () {
        if (!isResolved(news)) return undefined;
        if (!news.organization) return { action: "noop" } as const;
        if (output?.organization && output.organization !== news.organization)
          return yield* changed();
        // A supplied pair also requests a check for rotated credentials.
        return { action: "update" } as const;
      }),
    reconcile: ({ news, output }) =>
      Effect.gen(function* () {
        if (!news.organization)
          return (
            output ?? {
              organization: "",
              catalog: "",
              signing: Redacted.make(""),
              access: Redacted.make(""),
            }
          );
        const tokens = yield* read;
        if (
          !tokens ||
          (output?.organization && output.organization !== news.organization)
        )
          return yield* changed();
        const plan = yield* inspect(tokens, send);
        if (
          plan.organization !== news.organization ||
          (output?.catalog && output.catalog !== plan.existingCatalog) ||
          plan.missing.some((name) => !news.missing.includes(name))
        )
          return yield* changed();
        const configured = yield* plan.apply;
        if (output?.catalog && output.catalog !== configured.catalog)
          return yield* changed();
        return {
          ...configured,
          organization: plan.organization,
          access: tokens.access,
        };
      }),
    read: ({ output }) => Effect.succeed(output),
    list: () => Effect.succeed([]),
    delete: () => Effect.void,
  });
