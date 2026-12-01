/**
 * Names one alert as it leaves the environment: what the alerter's logs
 * and spans say a message is, so a send tried again is seen to be the same
 * one. It is never stored.
 */
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { Schema } from "effect";

const prefixed = PrefixedId.prefix("alr");

export const AlertId = prefixed.schema.pipe(Schema.brand("AlertId"));
export type AlertId = typeof AlertId.Type;

export const generate = prefixed.generate(AlertId);
