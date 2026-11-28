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
 */
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { DateTime, Result, Schema } from "effect";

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
  if (colon === -1 || !tokenPattern.test(name)) {
    return Result.fail(
      new SendUsage({
        message: `-H wants a header as "name: value", such as "stripe-signature: t=1,v1=abc". Got: ${text}`,
      }),
    );
  }
  return Result.succeed([name.toLowerCase(), text.slice(colon + 1).trim()]);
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

/** What a person is told once ingest has stored the request. */
export const accepted = (answer: Accepted, source: string): string => {
  const { id, deliveries } = answer;
  if (deliveries.length === 0) {
    return [
      `Received as ${id}.`,
      `No connection sends ${source} anywhere: it is stored and sent nowhere. \`dh routing\` shows the routing.`,
    ].join("\n");
  }
  return [
    `Received as ${id}, with ${deliveries.length === 1 ? "1 delivery" : `${deliveries.length} deliveries`}:`,
    ...deliveries.map((delivery) => `  ${delivery}`),
    "",
    "`dh tail` shows each outcome as it happens; `dh deliveries get <id>` shows one in full.",
  ].join("\n");
};
