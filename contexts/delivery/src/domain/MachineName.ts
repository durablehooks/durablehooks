/**
 * What a listening machine is called, for people: `--name`, else the
 * computer's own name (docs/relay.md, section 5). It is a label and is
 * treated as one: shown as text, never compared or trusted. Who is
 * listening is the principal that connected, not this.
 */
import { Schema } from "effect";

/** The longest machine name kept. */
export const machineNameMaxLength = 64;

/** A label for people, 1 to 64 characters. Never an identity. */
export const MachineName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(machineNameMaxLength),
);
export type MachineName = typeof MachineName.Type;
