/**
 * What a person is told of the secrets an environment has: for each kind
 * and name, the current secret's last four characters, when and by whom it
 * was set, and each previous one still accepted with when it stops being.
 * Never a secret.
 *
 * It is what `dh secrets list` prints and the dashboard's rows will show,
 * so it is the API's own answer too.
 */
import { Array as Arr, Order, Schema } from "effect";
import { SecretKind, type SecretRecord } from "./SecretRecord.ts";

/** A previous secret, accepted beside the current one until `acceptedUntil`. */
export class PreviousSecret extends Schema.Class<PreviousSecret>(
  "@durablehooks/signatures/PreviousSecret",
)({
  lastFour: Schema.String,
  setAt: Schema.DateTimeUtc,
  setBy: Schema.String,
  acceptedUntil: Schema.DateTimeUtc,
}) {}

export class SecretSummary extends Schema.Class<SecretSummary>(
  "@durablehooks/signatures/SecretSummary",
)({
  kind: SecretKind,
  name: Schema.String,
  /** The current secret's last four characters. */
  lastFour: Schema.String,
  setAt: Schema.DateTimeUtc,
  setBy: Schema.String,
  /** Those still accepted beside it, newest first. */
  previous: Schema.Array(PreviousSecret),
}) {}

/** Sources first, then destinations; by name within each. */
const listed = Order.combine(
  Order.mapInput(
    Order.Boolean,
    (summary: SecretSummary) => summary.kind === "destination",
  ),
  Order.mapInput(Order.String, (summary: SecretSummary) => summary.name),
);

const newestFirst = Order.flip(
  Order.mapInput(Order.Number, (record: SecretRecord) => record.version),
);

const previousOf = (record: SecretRecord): Array<PreviousSecret> =>
  record.acceptedUntil === null
    ? []
    : [
        new PreviousSecret({
          lastFour: record.lastFour,
          setAt: record.setAt,
          setBy: record.setBy,
          acceptedUntil: record.acceptedUntil,
        }),
      ];

/**
 * The summaries of the records given, which are those accepted now: one
 * per kind and name that has a current secret.
 */
export const summarize = (
  records: ReadonlyArray<SecretRecord>,
): ReadonlyArray<SecretSummary> => {
  const groups = new Map<string, Array<SecretRecord>>();
  for (const record of records) {
    const key = `${record.kind}\u0000${record.name}`;
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  const summaries: Array<SecretSummary> = [];
  for (const group of groups.values()) {
    const current = group.find((record) => record.acceptedUntil === null);
    // A name with only previous ones had its current one removed while
    // they were read: it has no secret to speak of.
    if (current !== undefined) {
      summaries.push(
        new SecretSummary({
          kind: current.kind,
          name: current.name,
          lastFour: current.lastFour,
          setAt: current.setAt,
          setBy: current.setBy,
          previous: Arr.sort(group, newestFirst).flatMap(previousOf),
        }),
      );
    }
  }
  return Arr.sort(summaries, listed);
};
