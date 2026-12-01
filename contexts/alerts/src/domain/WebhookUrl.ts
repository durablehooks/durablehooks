/**
 * The address an environment's alerts are posted to, when a person gives
 * one: a Slack incoming webhook's, or any endpoint that takes a JSON POST.
 *
 * It is a secret. A Slack incoming webhook's address is its credential:
 * whoever has it can post to the channel. So it is `Redacted` from the
 * moment it is read, is never quoted in an error (`InvalidWebhookUrl` says
 * why, never what), and is shown back only as its host and its last four
 * characters (`summaryOf`), as a provider's secret is shown by its last
 * four.
 *
 * What is checked here is what any deployment refuses: an absolute
 * `http` or `https` address of at most `maxLength` characters, with no
 * name or password in it. Whether it is a public address, which a
 * deployed stage also requires, is the routing context's rule for a
 * destination (`DestinationAddress`), which the API and the alerter join
 * to this; a context does not import another.
 */
import { Redacted, Result, Schema } from "effect";

/** The longest address taken: Slack's are about 80 characters. */
export const maxLength = 2048;

/** An address that will not do, and why, in words that never quote it. */
export class InvalidWebhookUrl extends Schema.TaggedError<InvalidWebhookUrl>()(
  "InvalidWebhookUrl",
  { reason: Schema.String },
) {}

/** What is shown in a webhook's place: where it goes and its last four. */
export const WebhookShown = Schema.Struct({
  host: Schema.String,
  lastFour: Schema.String,
});
export type WebhookShown = typeof WebhookShown.Type;

const refuse = (reason: string) =>
  Result.fail(new InvalidWebhookUrl({ reason }));

/**
 * The address given, read: trimmed, and refused unless it is an absolute
 * `http` or `https` address with no credentials in it. Answers it still
 * `Redacted`, with what is shown in its place.
 */
export const read = (
  given: Redacted.Redacted<string>,
): Result.Result<
  { readonly url: Redacted.Redacted<string>; readonly shown: WebhookShown },
  InvalidWebhookUrl
> => {
  const text = Redacted.value(given).trim();
  if (text === "") {
    return refuse("Give the address to post alerts to.");
  }
  if (text.length > maxLength) {
    return refuse(`The address is longer than ${maxLength} characters.`);
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refuse(
      "That is not an address. Give the whole of it, starting https://.",
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return refuse("The address must start https:// (or http://).");
  }
  if (url.username !== "" || url.password !== "") {
    return refuse("The address must not carry a name or a password.");
  }
  if (url.hostname === "") {
    return refuse("The address has no host.");
  }
  return Result.succeed({
    url: Redacted.make(text),
    shown: { host: url.host, lastFour: text.slice(-4) },
  });
};
