/**
 * `dh deliveries replay` and `dh requests replay`: what a call asked for,
 * and what is said about what was replayed. The commands themselves are in
 * `commands/Deliveries.ts` and `commands/Requests.ts`.
 *
 * `dh deliveries replay` is one command with two forms, so it reads as one
 * verb in help: a delivery named by its identifier, or every failed one
 * (`--failed`), narrowed by `--destination` and `--since`. Exactly one form
 * is given; anything else is refused before the API is called. The words
 * are "replay" throughout: a retry is what Durablehooks does on its own.
 */
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Option, Result, Schema } from "effect";
import { summaryLine } from "./DeliveryFormat.ts";

/** A call of `dh deliveries replay` that names neither form, or both. */
export class ReplayUsage extends Schema.TaggedError<ReplayUsage>()(
  "ReplayUsage",
  { message: Schema.String },
) {}

/**
 * What `dh deliveries replay` is to do. `Since` is however `--since` was
 * read: this module only checks that it was given with `--failed`.
 */
export type DeliveriesReplay<Since> =
  | { readonly _tag: "One"; readonly id: DeliveryId }
  | {
      readonly _tag: "Failed";
      readonly destination: Option.Option<string>;
      readonly since: Option.Option<Since>;
    };

/** Which form of `dh deliveries replay` its arguments and flags name. */
export const choose = <Since>(input: {
  readonly id: Option.Option<DeliveryId>;
  readonly failed: boolean;
  readonly destination: Option.Option<string>;
  readonly since: Option.Option<Since>;
}): Result.Result<DeliveriesReplay<Since>, ReplayUsage> => {
  if (Option.isSome(input.id)) {
    if (
      input.failed ||
      Option.isSome(input.destination) ||
      Option.isSome(input.since)
    ) {
      return Result.fail(
        new ReplayUsage({
          message:
            "Give a delivery to replay, or --failed to replay the failed ones, not both.\n--destination and --since narrow --failed.",
        }),
      );
    }
    return Result.succeed({ _tag: "One", id: input.id.value });
  }
  if (!input.failed) {
    return Result.fail(
      new ReplayUsage({
        message:
          "Say what to replay: a delivery, such as `dh deliveries replay dlv_01...`, or every failed one, with `dh deliveries replay --failed`.",
      }),
    );
  }
  return Result.succeed({
    _tag: "Failed",
    destination: input.destination,
    since: input.since,
  });
};

/** What a bulk replay did, once every batch has been replayed. */
export const replayedCount = (count: number): string =>
  count === 0
    ? "No failed deliveries to replay."
    : `Replayed ${count} failed ${count === 1 ? "delivery" : "deliveries"}.`;

/**
 * The deliveries a request was replayed to, one line each, or why there
 * were none: routing sends its source nowhere, or not to the one named.
 */
export const requestReplayed = (
  replayed: ReadonlyArray<Delivery>,
  destination: Option.Option<string>,
): string => {
  if (replayed.length > 0) {
    return replayed.map(summaryLine).join("\n");
  }
  return Option.match(destination, {
    onNone: () =>
      "Nothing replayed: routing sends this request's source nowhere.\nConnect the source to a destination, run `dh apply`, and replay it again.",
    onSome: (name) =>
      `Nothing replayed: routing does not send this request's source to ${name}.`,
  });
};
