/**
 * Who a request comes from, once its credentials have been checked.
 *
 * - `Anyone`: the stack runs with sign-in off, as it does on a developer's
 *   own machine. Every request may do everything.
 * - `SignedInUser`: a person with a session. They reach what their
 *   workspaces own.
 * - `KeyHolder`: a program with an API key. It reaches one environment.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { ApiKeyId } from "./ApiKey.ts";
import { UserId } from "./UserId.ts";

export class Anyone extends Schema.TaggedClass<Anyone>()("Anyone", {}) {}

export class SignedInUser extends Schema.TaggedClass<SignedInUser>()(
  "SignedInUser",
  { userId: UserId },
) {}

export class KeyHolder extends Schema.TaggedClass<KeyHolder>()("KeyHolder", {
  keyId: ApiKeyId,
  environmentId: EnvironmentId,
}) {}

export const Principal = Schema.Union([Anyone, SignedInUser, KeyHolder]);
export type Principal = typeof Principal.Type;
