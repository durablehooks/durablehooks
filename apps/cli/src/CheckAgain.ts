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
 * What one check did is said in rows, as `dh send` says a verdict:
 * verified, with its deliveries; released and why; still held, with the
 * reason and its preset's hint (`VerdictFormat.reasonBlock`); or not held,
 * with nothing done. Every held request is said as one line of counts, as
 * the doc shows: "Checked 50 again: 50 verified and queued"
 *
 * Queued, never delivered: checking again makes the deliveries, and the
 * destination's answer comes later, so the response is pointed to rather
 * than promised. A test event still held was made to fail on purpose, so
 * it is counted apart and never asks for a secret.
 */
import type { RequestCheck } from "@durablehooks/api/CheckAgain";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Option, Result, Schema } from "effect";
import { deliveriesRows } from "./Send.ts";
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
        message: "Give a request or --failed, not both.",
      }),
    );
  }
  if (Option.isSome(input.id)) {
    return Option.isSome(input.source)
      ? Result.fail(
          new CheckAgainUsage({
            message:
              "--source narrows --failed; it does not go with a request.",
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
        "Which request? Give one (dh requests verify req_01...) or --failed for every held one.",
    }),
  );
};

/**
 * Its deliveries, as the `Deliveries` row: each, or none; and where their
 * responses show, since a delivery made is only queued.
 */
const delivered = (check: RequestCheck): ReadonlyArray<string> => [
  ...deliveriesRows(check.deliveries, check.source ?? "its source"),
  ...(check.deliveries.length === 0
    ? []
    : [`Queued. Responses: dh requests deliveries ${check.requestId}`]),
];

/** What one check did, as `dh requests verify <id>` says it. */
export const one = (check: RequestCheck): string => {
  const id = check.requestId;
  const verification = check.verification;
  switch (check.outcome) {
    case "verified":
      return [
        VerdictFormat.row(
          "Checked",
          `${id}  verified (${verification?.scheme ?? "?"})`,
        ),
        ...delivered(check),
      ].join("\n");
    case "released":
      return [
        VerdictFormat.row(
          "Checked",
          `${id}  released (${verification === null ? "source no longer verifies" : "report mode"})`,
        ),
        ...(verification === null
          ? []
          : VerdictFormat.reasonBlock(verification)),
        ...delivered(check),
      ].join("\n");
    case "held":
      return [
        VerdictFormat.row("Checked", `${id}  still held`),
        ...(verification === null
          ? []
          : VerdictFormat.reasonBlock(verification)),
        check.test === true
          ? "A test event made to fail; there is nothing to fix."
          : check.source === null
            ? "Fix the source's secret, then check again."
            : `Fix the secret, then check again: dh secrets set ${check.source}`,
      ].join("\n");
    case "notHeld":
      return `${id} is not held (${
        verification === null
          ? "not checked"
          : verification.status === "verified"
            ? "verified"
            : "failed, delivered in report mode"
      }); nothing to do.`;
  }
};

/** Whether a check left a request from the sender held, not a test event. */
const senderHeld = (check: RequestCheck): boolean =>
  check.outcome === "held" && check.test !== true;

/**
 * Whether any check left a request from the sender held. A test event
 * held again failed as it was made to, so it is no reason to exit 1.
 */
export const anyHeld = (checks: ReadonlyArray<RequestCheck>): boolean =>
  checks.some(senderHeld);

/** The reason most of those still held failed for, as a sentence. */
const commonestReason = (
  checks: ReadonlyArray<RequestCheck>,
): Option.Option<string> => {
  const byReason = new Map<string, Array<RequestCheck>>();
  for (const check of checks) {
    const reason = check.verification?.reason;
    if (senderHeld(check) && reason !== undefined && reason !== null) {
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
      onNone: () => "No held requests.",
      onSome: (name) => `No held requests from ${name}.`,
    });
  }
  const count = (outcome: RequestCheck["outcome"], nowhere?: boolean) =>
    checks.filter(
      (check) =>
        check.outcome === outcome &&
        (nowhere === undefined || (check.deliveries.length === 0) === nowhere),
    ).length;
  const heldTests = checks.filter(
    (check) => check.outcome === "held" && check.test === true,
  ).length;
  const queued = checks.reduce(
    (total, check) => total + check.deliveries.length,
    0,
  );
  // Queued only where a connection gave it a delivery.
  const parts = [
    [count("verified", false), "verified and queued"],
    [count("verified", true), "verified and sent nowhere"],
    [count("released", false), "released and queued"],
    [count("released", true), "released and sent nowhere"],
    [checks.filter(senderHeld).length, "still held"],
    [
      heldTests,
      heldTests === 1 ? "test event still held" : "test events still held",
    ],
    [count("notHeld"), "no longer held"],
  ] as const;
  const said = parts
    .filter(([counted]) => counted > 0)
    .map(([counted, words]) => `${counted} ${words}`)
    .join(", ");
  return [
    `Checked ${checks.length} again: ${said}`,
    ...(queued === 0
      ? []
      : [
          `${queued} ${queued === 1 ? "delivery" : "deliveries"} queued. Responses: dh deliveries list`,
        ]),
    ...Option.match(commonestReason(checks), {
      onNone: () => [],
      onSome: (reason) => [
        VerdictFormat.wrap(`Most still held: ${reason}`, "", "  "),
      ],
    }),
  ].join("\n");
};
