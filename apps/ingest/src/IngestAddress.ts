/**
 * What the address in an ingest URL names.
 *
 * With sign-in on, an address is an environment's slug and is looked up in
 * the directory. An address that names no environment is refused before any
 * environment object is touched, so a stranger cannot create one by guessing.
 *
 * With sign-in off there is no directory: an address is `local`, for the
 * local environment, or an environment's identifier written out, and any
 * well-formed identifier is an environment.
 */
import {
  EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { Option, Schema } from "effect";

/** The address of the local environment when sign-in is off. */
export const localAddress = "local";

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);

/** The slug an address is, if it is shaped like one. */
export const slugOf = Schema.decodeUnknownOption(EnvironmentSlug);

/** The environment an address names when sign-in is off. */
export const openEnvironment = (
  address: string,
): Option.Option<EnvironmentId> =>
  address === localAddress
    ? Option.some(localEnvironment)
    : decodeEnvironmentId(address);
