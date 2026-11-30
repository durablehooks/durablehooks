/**
 * The machine an environment was last listened to from, as the directory
 * remembers it (docs/relay.md, section 5): its name and when it connected.
 * An environment with one is "linked from a machine".
 *
 * It is written each time a listener's socket is let in, and never cleared,
 * so it says nothing about whether the machine is there now: that is asked
 * of the environment's object (`presence`), which holds the socket. Keeping
 * it here lets a list of environments say which are linked without waking
 * every object.
 *
 * The name is the relay's machine name (the delivery context's
 * `MachineName`), which this context cannot import: it is the same label,
 * checked the same way, and passed across by the API Worker, which may
 * import both. It is a label for people, shown as text and never trusted.
 */
import { Schema } from "effect";

/** The longest machine name kept: the relay's own limit. */
export const machineLabelMaxLength = 64;

/** A machine's name as it sent it: 1 to 64 characters, never an identity. */
export const MachineLabel = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(machineLabelMaxLength),
);
export type MachineLabel = typeof MachineLabel.Type;

export class LinkedMachine extends Schema.Class<LinkedMachine>(
  "@durablehooks/tenancy/LinkedMachine",
)({
  name: MachineLabel,
  /** When it last connected: not when it left, which nothing records. */
  connectedAt: Schema.DateTimeUtc,
}) {}
