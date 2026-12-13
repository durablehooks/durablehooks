/**
 * How a key is named wherever a person reads about it: by its secret's
 * last characters, and whether that secret is the current one or a
 * previous one still accepted while a secret is rolled.
 *
 * It is all a check ever says of a key. It is plain data, so it crosses
 * the Worker and object boundary as JSON and is safe to store with a
 * request's verdict.
 *
 * Two secrets may end in the same four characters, so a stored key also
 * says when its secret was set (`setAt`), which nothing secret can be read
 * from: the dashboard compares it with the secret in force to tell
 * whether a request proves that one (`SourceSetup.proofOf`). A key made
 * with no stored secret behind it (a secret pasted to try, `dh verify`)
 * has none, and a verdict stored before it was said has none either.
 */
import { Schema } from "effect";

/** `current` is the secret in force; `previous` one still accepted. */
export const Standing = Schema.Literals(["current", "previous"]);
export type Standing = typeof Standing.Type;

export class KeyLabel extends Schema.Class<KeyLabel>(
  "@durablehooks/signatures/KeyLabel",
)({
  /** The secret's last characters (`SigningSecret.lastFour`). */
  lastFour: Schema.String,
  standing: Standing,
  /** When the stored secret it was made from was set. */
  setAt: Schema.optionalKey(Schema.DateTimeUtc),
}) {}
