/**
 * What a hand-out sent beside the request's own headers, as a person is
 * shown it on an attempt (docs/timeline.md, "An attempt's detail"): each
 * header we added, with its value, except a signature, which is described
 * (who made it, with which secret's last four) and never carries its
 * value; and the names of the sender's headers forwarded as they came.
 *
 * A signature's value is never kept, for the reason docs/signatures.md
 * gives for never showing the signature expected: a test event's body is
 * the caller's, so a signature shown back would sign any body for whoever
 * can send one. The summary is made where the headers are made (the
 * signatures context's `DeliveryHeaders`, through `DeliverySigning`), so
 * nothing reads a signature back to leave it out.
 *
 * This context keeps it as data, as it keeps a verdict: it does not know
 * how a signature is made, and the shapes here are what the host passes
 * on. The hand-out writes it on the delivery's row with the claim, and
 * the attempt that claim comes to takes it (`DeliveryRepository`).
 */
import { Schema } from "effect";
import { isDropped } from "./ForwardedHeaders.ts";
import type { Headers } from "./ReceivedRequest.ts";

/** A secret as a person knows it: its last characters, and its standing. */
export const SecretLabel = Schema.Struct({
  lastFour: Schema.String,
  /** `current`, or `previous`: still accepted while a secret is rolled. */
  standing: Schema.Literals(["current", "previous"]),
});
export type SecretLabel = typeof SecretLabel.Type;

/** Ours: Standard Webhooks', made with the destination's secrets. */
export const Ours = Schema.TaggedStruct("Ours", {
  /** Every secret it was made with, the current first. */
  secrets: Schema.Array(SecretLabel),
});

/** A provider's, made fresh for a request we verified. */
export const Fresh = Schema.TaggedStruct("Fresh", {
  /** The scheme it is made as: a preset's name, such as `stripe`. */
  scheme: Schema.String,
  /** The source's secrets in force it was made with, the current first. */
  secrets: Schema.Array(SecretLabel),
});

/** The sender's own, carried as it sent it, beside ours. */
export const Senders = Schema.TaggedStruct("Senders", {});

/** Who made a signature a header carries. */
export const Signer = Schema.Union([Ours, Fresh, Senders]);
export type Signer = typeof Signer.Type;

/** A header we added, with its value. */
export const Shown = Schema.TaggedStruct("Shown", {
  name: Schema.String,
  value: Schema.String,
});

/** A header carrying a signature: who made it, never its value. */
export const Signature = Schema.TaggedStruct("Signature", {
  name: Schema.String,
  /** In the order they are in the header. */
  signers: Schema.NonEmptyArray(Signer),
});

export const AddedHeader = Schema.Union([Shown, Signature]);
export type AddedHeader = typeof AddedHeader.Type;

export const SentHeaders = Schema.Struct({
  /** Every header we set over the forwarded ones, in the order set. */
  added: Schema.Array(AddedHeader),
  /**
   * The names of the sender's headers sent as they arrived: the rest of
   * what went, which the request's own headers show.
   */
  forwarded: Schema.Array(Schema.String),
});
export type SentHeaders = typeof SentHeaders.Type;

/**
 * What a hand-out sent: `ours`, the headers this context adds (its
 * identifiers, `ForwardedHeaders.ts`), shown; then what signing added, as
 * it described them; and the request's headers forwarded under their own
 * names, which are every one kept that nothing was set over.
 */
export const of = (input: {
  readonly received: Headers;
  readonly ours: Headers;
  readonly signed: ReadonlyArray<AddedHeader>;
}): SentHeaders => {
  const set = new Set([
    ...Object.keys(input.ours),
    ...input.signed.map((header) => header.name),
  ]);
  return {
    added: [
      ...Object.entries(input.ours)
        .filter(([name]) => !input.signed.some((one) => one.name === name))
        .map(([name, value]) => Shown.make({ name, value })),
      ...input.signed,
    ],
    forwarded: Object.keys(input.received).filter(
      (name) => !isDropped(name) && !set.has(name),
    ),
  };
};
