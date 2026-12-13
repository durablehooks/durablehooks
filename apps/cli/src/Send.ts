/**
 * The parts of `dh send` that are decided without sending anything: what
 * `-H` and `-d` mean, what is sent when they are not given, and how ingest's
 * answer is told to a person. Kept apart from the command so each rule is
 * tested on its own.
 *
 * `dh send` stands in for the `curl` a developer would otherwise type, so
 * its flags read like curl's: `-H "name: value"` and `-d`, where `-d @file`
 * reads a file and `-d -` reads standard input. Unlike curl, the body is
 * sent as JSON unless a header says otherwise, because webhooks almost
 * always are.
 *
 * Ingest says nothing of a webhook's verdict but that it held one (a 401
 * with the request's identifier): the reason is the API's to tell, to
 * whoever may read the request. So `dh send` reads it back, and says the
 * verdict beside the request (`verified (stripe)`), and why one was held
 * or failed (`VerdictFormat.ts`). A request not checked is told of exactly
 * as before verdicts.
 */
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { Verification } from "@durablehooks/delivery/domain/Verification";
import { DateTime, Result, Schema } from "effect";
import * as VerdictFormat from "./VerdictFormat.ts";

/** `-H` or `-d` was given something that cannot be sent. */
export class SendUsage extends Schema.TaggedError<SendUsage>()("SendUsage", {
  message: Schema.String,
}) {}

/** Nothing answered where the API says ingest is served. */
export class IngestUnreachable extends Schema.TaggedError<IngestUnreachable>()(
  "IngestUnreachable",
  { message: Schema.String },
) {}

/** Ingest answered, and did not store the request. */
export class IngestRefused extends Schema.TaggedError<IngestRefused>()(
  "IngestRefused",
  { message: Schema.String },
) {}

/** A header name, as HTTP allows it: a token. */
const tokenPattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** One `-H "name: value"`, as a lower-cased name and its value. */
export const header = (
  text: string,
): Result.Result<readonly [string, string], SendUsage> => {
  const colon = text.indexOf(":");
  const name = (colon === -1 ? text : text.slice(0, colon)).trim();
  if (
    colon === -1 ||
    !tokenPattern.test(name) ||
    /[\u0000-\u001f\u007f-\u009f]/.test(text.slice(0, colon))
  ) {
    return Result.fail(
      new SendUsage({
        message: `-H wants "name: value", such as "stripe-signature: t=1,v1=abc".`,
      }),
    );
  }
  const value = text.slice(colon + 1).trim();
  // HTTP refuses a control character in a value, and a line break would
  // start another header: refused before anything is saved or sent, and
  // not repeated to the terminal.
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text.slice(colon + 1))) {
    return Result.fail(
      new SendUsage({
        message: `-H ${name}: a header's value cannot hold a line break or another control character.`,
      }),
    );
  }
  if (!value)
    return Result.fail(
      new SendUsage({
        message: `-H ${name}: provide a non-empty header value.`,
      }),
    );
  return Result.succeed([name.toLowerCase(), value]);
};

/** Every `-H`, later ones replacing earlier ones of the same name. */
export const headers = (
  texts: ReadonlyArray<string>,
): Result.Result<Record<string, string>, SendUsage> => {
  const all: Record<string, string> = {};
  for (const text of texts) {
    const parsed = header(text);
    if (Result.isFailure(parsed)) {
      return Result.fail(parsed.failure);
    }
    const [name, value] = parsed.success;
    all[name] = value;
  }
  return Result.succeed(all);
};

/** Where `-d` says the body comes from. */
export type BodySource =
  | { readonly _tag: "Sample" }
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "File"; readonly path: string }
  | { readonly _tag: "Stdin" };

/** `-d <text>`, `-d @<file>`, `-d -`, or no `-d` at all. */
export const bodySource = (data: string | undefined): BodySource => {
  if (data === undefined) {
    return { _tag: "Sample" };
  }
  if (data === "-") {
    return { _tag: "Stdin" };
  }
  if (data.startsWith("@") && data.length > 1) {
    return { _tag: "File", path: data.slice(1) };
  }
  return { _tag: "Text", text: data };
};

/**
 * What is sent when no body is given: a small JSON event that says what it
 * is, so it is recognisable when it reaches the app.
 */
export const sample = (source: string, at: DateTime.Utc): string =>
  JSON.stringify({
    type: "durablehooks.test",
    source,
    sentAt: DateTime.formatIso(at),
  });

/** The content type the body is sent with: the one `-H` gave, else JSON. */
export const contentTypeOf = (given: Readonly<Record<string, string>>) =>
  given["content-type"] ?? "application/json";

/**
 * What ingest answers a sender it stored the request of: the request, and
 * one delivery per connected destination.
 */
export const Accepted = Schema.Struct({
  id: RequestId,
  deliveries: Schema.Array(DeliveryId),
});
export type Accepted = typeof Accepted.Type;

/** What ingest answers when it did not store the request. */
export const Refused = Schema.Struct({ error: Schema.String });

/**
 * What ingest answers a sender whose webhook it held: stored, failed
 * verification, given no delivery. The reason is not in it.
 */
export const Held = Schema.Struct({ id: RequestId, error: Schema.String });

/** A request's verdict, as `dh send` reads it back to say it. */
type Verdict = Pick<Verification, "status" | "mode" | "scheme" | "check">;

/**
 * The `Deliveries` row of a result: each delivery's identifier, or none
 * when routing sends `source` nowhere.
 */
export const deliveriesRows = (
  deliveries: ReadonlyArray<string>,
  source: string,
): ReadonlyArray<string> =>
  deliveries.length === 0
    ? [VerdictFormat.row("Deliveries", `none (${source} is not routed)`)]
    : VerdictFormat.rows("Deliveries", deliveries);

/**
 * What a person is told once ingest has stored the request, as rows: the
 * request with its verdict when it was checked (`verified (stripe)`, or
 * `failed (report mode)` with the reason beneath), then its deliveries.
 */
export const accepted = (
  answer: Accepted,
  source: string,
  verification: Verdict | null = null,
): string => {
  const { id, deliveries } = answer;
  const verdict =
    verification === null
      ? ""
      : verification.status === "failed"
        ? "  failed (report mode)"
        : `  verified (${verification.scheme})`;
  return [
    VerdictFormat.row("Received", `${id}${verdict}`),
    ...(verification !== null && verification.status === "failed"
      ? VerdictFormat.reasonBlock(verification)
      : []),
    ...deliveriesRows(deliveries, source),
  ].join("\n");
};
