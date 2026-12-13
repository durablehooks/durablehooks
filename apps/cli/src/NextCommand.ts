/**
 * A setup command can override the developer's usual environment. Keep
 * that choice in every suggested follow-up, especially before the person
 * types a secret. Only a bare API origin can appear in a command. An API
 * key, credentials, a private path or a query never should.
 */
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  SourceName,
  DestinationName,
} from "@durablehooks/routing/domain/Names";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Option, Schema } from "effect";
import type { Inputs } from "./Target.ts";

const origin = Schema.is(
  Schema.String.check(
    Schema.isPattern(/^https?:\/\/(?:[\w.-]+|\[[a-fA-F0-9:]+\])(?::\d+)?\/?$/),
  ),
);

export const forEnvironment = (
  id: EnvironmentId,
  flags: Pick<Inputs, "local" | "apiUrl">,
) => {
  const base = `-e ${id}`;
  const target = flags.local
    ? `${base} --local`
    : Option.match(flags.apiUrl, {
        onNone: () => base,
        onSome: (url) =>
          origin(url)
            ? `${base} --api-url ${url.includes("[") ? `'${url}'` : url}`
            : undefined,
      });
  return {
    target,
    // A project with a dh dev target must not intercept the managed example.
    trigger:
      target === undefined || flags.local ? target : `${target} --hosted`,
    setSecret: (source: string) =>
      target !== undefined && Schema.is(SourceName)(source)
        ? `dh secrets set ${source} ${target}`
        : undefined,
    // Load a destination key privately in the shell that starts the app,
    // even when the developer connected it after starting dh listen.
    loadDestination: (name: string) =>
      target !== undefined && Schema.is(DestinationName)(name)
        ? `export DURABLEHOOKS_SIGNING_SECRET="$(dh secrets reveal --destination ${name} ${target})"`
        : undefined,
    // Read what came of a replay where it was made. An identifier is
    // branded, so it carries nothing a shell would read.
    deliveryGet: (delivery: DeliveryId) =>
      target === undefined
        ? `dh deliveries get ${delivery}, on the same API in environment ${id}`
        : `dh deliveries get ${delivery} ${target}`,
    // Send a delivery again where it failed, once its cause is fixed.
    deliveryReplay: (delivery: DeliveryId) =>
      target === undefined
        ? `dh deliveries replay ${delivery}, on the same API in environment ${id}`
        : `dh deliveries replay ${delivery} ${target}`,
    requestDeliveries: (request: RequestId) =>
      target === undefined
        ? `dh requests deliveries ${request}, on the same API in environment ${id}`
        : `dh requests deliveries ${request} ${target}`,
    manual: `Set the signing secret on the same API in environment ${id}.`,
  };
};

export const held = (verify: Presets.PresetName) =>
  `Webhooks are held until they pass ${Presets.presetOf(verify).title} verification.`;
