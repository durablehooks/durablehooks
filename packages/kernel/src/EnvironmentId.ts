/**
 * Names one environment: the unit that owns webhook data. Every environment
 * has its own database, so an `EnvironmentId` also says where a record lives.
 */
import { Schema } from "effect";
import * as PrefixedId from "./PrefixedId.ts";

const prefixed = PrefixedId.prefix("env");

export const EnvironmentId = prefixed.schema.pipe(
  Schema.brand("EnvironmentId"),
);
export type EnvironmentId = typeof EnvironmentId.Type;

export const generate = prefixed.generate(EnvironmentId);

/** The lowest identifier that could have been made at a given time. */
export const floor = prefixed.floor(EnvironmentId);

/**
 * The environment a local stack uses when none is named. It is a well-formed
 * identifier like any other, so nothing treats it specially: it only saves
 * naming one on every command while working on one machine.
 */
export const local = EnvironmentId.make("env_00000000000000000000000000");
