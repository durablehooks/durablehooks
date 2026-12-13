/**
 * Why a URL is refused:
 *
 * - `unreadable`: not a URL `fetch` could read.
 * - `scheme`: neither http nor https.
 * - `credentials`: it carries a user name or password.
 * - `this-machine`: the machine that sends it (`localhost`, loopback).
 * - `private`: an address not on the internet (a private network,
 *   link-local, documentation, multicast, reserved).
 * - `not-public-name`: a name the public internet does not have.
 */
import { Schema } from "effect";

export const RefusalKind = Schema.Literals([
  "unreadable",
  "scheme",
  "credentials",
  "this-machine",
  "private",
  "not-public-name",
]);
export type RefusalKind = typeof RefusalKind.Type;
