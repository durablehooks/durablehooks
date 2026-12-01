/**
 * The setting that turns account mail on: `DURABLEHOOKS_MAIL_FROM`, the
 * address mail is sent from, such as `noreply@mail.example.com`. Its domain
 * must be one the account has set up for Cloudflare Email Sending.
 *
 * Unset or empty, the deployment has no mail: no binding is made, nothing
 * of Email Sending is asked of the account, and accounts work as they did
 * before there was mail (no confirmed addresses, no reset). GitHub passes a
 * repository variable that does not exist as an empty string, so empty is
 * unset. An address that is not one stops the stack when it is planned,
 * rather than deploy a sign-in that cannot send its codes.
 *
 * Read in the API Worker's outer Effect, so Alchemy binds it, as it binds
 * every `Config` read there, as a secret.
 */
import { Config, Effect, Option, Schema } from "effect";

/** The name the setting is read under, here and in CI. */
export const settingName = "DURABLEHOOKS_MAIL_FROM";

/** An address to send from: one `@`, a dot in the domain, no spaces. */
export const SenderAddress = Schema.String.check(
  Schema.isPattern(/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>".]+$/, {
    message: `Expected ${settingName} to be an email address, such as noreply@mail.example.com`,
  }),
);

const decode = Schema.decodeUnknownOption(SenderAddress);

/**
 * The sender, if the deployment has one. An empty value is none; one that
 * is not an address stops the stack, with the reason.
 */
export const setting = Effect.gen(function* () {
  const given = Option.filter(
    Option.map(yield* Config.option(Config.String(settingName)), (text) =>
      text.trim(),
    ),
    (text) => text !== "",
  );
  if (Option.isNone(given)) {
    return Option.none<string>();
  }
  const address = decode(given.value);
  if (Option.isNone(address)) {
    return yield* Effect.die(
      new Error(
        `${settingName} is not an email address. Give the address account mail is sent from, such as noreply@mail.example.com, or leave it unset for no mail.`,
      ),
    );
  }
  return address;
});
