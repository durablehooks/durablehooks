/**
 * `dh requests verify`: which form a call names, and what is said of what
 * checking held requests again did (docs/signatures.md, "Checking
 * again"). The command is in `commands/Requests.ts`.
 *
 * One command, two forms, as `dh deliveries replay` is: a request by its
 * identifier, or every held one (`--failed`), narrowed by `--source`.
 * Exactly one form is given; anything else is refused before the API is
 * called.
 *
 * What one check did is said as `dh send` says a verdict: verified and
 * delivered, with its deliveries; released and why; still held, with the
 * reason and its preset's hint (`VerdictFormat.reasonBlock`); or not held,
 * with nothing done. Every held request is said as one line of counts, as
 * the doc shows: "Checked 50 again: 50 verified and delivered."
 */
import type { RequestCheck } from "@durablehooks/api/CheckAgain";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Option, Result, Schema } from "effect";
import * as VerdictFormat from "./VerdictFormat.ts";

/** A call of `dh requests verify` that names neither form, or both. */
export class CheckAgainUsage extends Schema.TaggedError<CheckAgainUsage>()(
  "CheckAgainUsage",
  { message: Schema.String },
) {}

/** What `dh requests verify` is to do. */
export type CheckAgainChoice =
  | { readonly _tag: "One"; readonly id: RequestId }
  | { readonly _tag: "Held"; readonly source: Option.Option<string> };

/** Which form its argument and flags name. */
export const choose = (input: {
  readonly id: Option.Option<RequestId>;
  readonly failed: boolean;
  readonly source: Option.Option<string>;
}): Result.Result<CheckAgainChoice, CheckAgainUsage> => {
  if (Option.isSome(input.id) && input.failed) {
    return Result.fail(
      new CheckAgainUsage({
        message:
          "Give a request to check again, or --failed for every held one: not both.",
      }),
    );
  }
  if (Option.isSome(input.id)) {
    return Option.isSome(input.source)
      ? Result.fail(
          new CheckAgainUsage({
            message:
              "--source narrows --failed. A request named by its identifier is checked as it is.",
          }),
        )
      : Result.succeed({ _tag: "One", id: input.id.value });
  }
  if (input.failed) {
    return Result.succeed({ _tag: "Held", source: input.source });
  }
  return Result.fail(
    new CheckAgainUsage({
      message:
        "Give a request to check again, such as `dh requests verify req_01...`, or --failed for every held one.",
    }),
  );
};

const deliveriesWord = (count: number) =>
  count === 1 ? "1 delivery" : `${count} deliveries`;

/** Its deliveries: with how many, then one per line; or sent nowhere. */
const delivered = (check: RequestCheck): ReadonlyArray<string> =>
  check.deliveries.length === 0
    ? [
        `No connection sends ${check.source ?? "its source"} anywhere: it is stored and sent nowhere. \`dh routing\` shows the routing.`,
      ]
    : check.deliveries.map((delivery) => `  ${delivery}`);

/** The first line's end: how many deliveries follow, if any do. */
const withDeliveries = (check: RequestCheck) =>
  check.deliveries.length === 0
    ? "."
    : `, with ${deliveriesWord(check.deliveries.length)}:`;

/** "and delivered", only where a connection gave it a delivery. */
const andDelivered = (check: RequestCheck) =>
  check.deliveries.length === 0 ? "" : ", and delivered";

/** What one check did, as `dh requests verify <id>` says it. */
export const one = (check: RequestCheck): string => {
  const id = check.requestId;
  const verification = check.verification;
  switch (check.outcome) {
    case "verified":
      return [
        `Checked ${id} again: verified (${verification?.scheme ?? "?"})${andDelivered(check)}${withDeliveries(check)}`,
        ...delivered(check),
      ].join("\n");
    case "released":
      return [
        `Checked ${id} again: released${andDelivered(check)}${withDeliveries(check)}`,
        ...delivered(check),
        ...(verification === null
          ? [
              check.deliveries.length === 0
                ? `Its source no longer verifies, so nothing holds it.`
                : `Its source no longer verifies, so nothing holds it: it was delivered with no verdict.`,
            ]
          : [
              check.deliveries.length === 0
                ? `It failed as ${verification.scheme} again, and is no longer held: its source now reports, and does not enforce.`
                : `It failed as ${verification.scheme} again, and was delivered anyway: its source now reports, and does not enforce.`,
              ...VerdictFormat.reasonBlock(verification),
            ]),
      ].join("\n");
    case "held":
      return [
        `Checked ${id} again: still held, and not delivered.`,
        ...(verification === null
          ? []
          : VerdictFormat.reasonBlock(verification)),
        check.source === null
          ? "Once its source's secret is right, check it again."
          : `Set the source's secret with \`dh secrets set ${check.source}\`, then check it again.`,
      ].join("\n");
    case "notHeld":
      return `${id} is not held, so nothing was done: ${
        verification === null
          ? "its source did not verify it."
          : verification.status === "verified"
            ? "it is verified."
            : "it failed verification under report, and was delivered anyway."
      }`;
  }
};

/** Whether any check left its request held. */
export const anyHeld = (checks: ReadonlyArray<RequestCheck>): boolean =>
  checks.some((check) => check.outcome === "held");

/** The reason most of those still held failed for, as a sentence. */
const commonestReason = (
  checks: ReadonlyArray<RequestCheck>,
): Option.Option<string> => {
  const byReason = new Map<string, Array<RequestCheck>>();
  for (const check of checks) {
    const reason = check.verification?.reason;
    if (check.outcome === "held" && reason !== undefined && reason !== null) {
      byReason.set(reason, [...(byReason.get(reason) ?? []), check]);
    }
  }
  const [commonest] = [...byReason.values()].sort(
    (a, b) => b.length - a.length,
  );
  const first = commonest?.[0]?.verification;
  return first === undefined || first === null
    ? Option.none()
    : VerdictFormat.reasonSentence(first);
};

/**
 * What checking every held request again did, as one line of counts, and
 * of those still held, why most of them are.
 */
export const summary = (
  checks: ReadonlyArray<RequestCheck>,
  source: Option.Option<string>,
): string => {
  if (checks.length === 0) {
    return Option.match(source, {
      onNone: () => "No request is held: there is nothing to check again.",
      onSome: (name) =>
        `No request from ${name} is held: there is nothing to check again.`,
    });
  }
  const count = (outcome: RequestCheck["outcome"], nowhere?: boolean) =>
    checks.filter(
      (check) =>
        check.outcome === outcome &&
        (nowhere === undefined || (check.deliveries.length === 0) === nowhere),
    ).length;
  // Delivered only where a connection gave it a delivery.
  const parts = [
    [count("verified", false), "verified and delivered"],
    [count("verified", true), "verified and sent nowhere"],
    [count("released", false), "released and delivered"],
    [count("released", true), "released and sent nowhere"],
    [count("held"), "still held"],
    [count("notHeld"), "no longer held"],
  ] as const;
  const said = parts
    .filter(([counted]) => counted > 0)
    .map(([counted, words]) => `${counted} ${words}`)
    .join(", ");
  return [
    `Checked ${checks.length} again: ${said}.`,
    ...Option.match(commonestReason(checks), {
      onNone: () => [],
      onSome: (reason) => [
        VerdictFormat.wrap(`Most still held: ${reason}`, "", "  "),
      ],
    }),
  ].join("\n");
};
