/**
 * How a key is named wherever a person reads about it: by its secret's
 * last characters, and whether that secret is the current one or a
 * previous one still accepted while a secret is rolled.
 *
 * It is all a check ever says of a key. It is plain data, so it crosses
 * the Worker and object boundary as JSON and is safe to store with a
 * request's verdict.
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
}) {}
