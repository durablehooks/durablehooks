/**
 * How the secrets key is written as text in the Secrets Store: its 32
 * bytes in hexadecimal, 64 characters, which is how the bootstrap stack's
 * `Alchemy.Random` writes what it generates. The Worker reads it back to
 * bytes here, and refuses anything else rather than encrypt under a key
 * of the wrong length.
 *
 * Also the key a local stack makes when none is given: a fixed value, so
 * `alchemy dev`, the integration tests and the end-to-end stacks need no
 * variable set, and an environment's secrets survive restarting a local
 * stack. It is in this file for everyone to read, so it protects nothing,
 * and only a local stack ever uses it: a deployed stage looks its key up
 * in the account (`AccountSecret`), where only the bootstrap stack's
 * random one is.
 */
import { Option, Result } from "effect";
import { Hex } from "effect/encoding";
import { keyBytes } from "./SecretsKeySecretName.ts";

/** The key's bytes from its text: 64 hexadecimal characters, else `None`. */
export const decode = (text: string): Option.Option<Uint8Array> => {
  if (text.length !== keyBytes * 2) {
    return Option.none();
  }
  const bytes = Hex.decode(text);
  return Result.isSuccess(bytes) && bytes.success.length === keyBytes
    ? Option.some(bytes.success)
    : Option.none();
};

/** The key of every local stack started without `DURABLEHOOKS_SECRETS_KEY`. */
export const developmentKey =
  "6c6f63616c2d6f6e6c792d6e6f742d612d7365637265742d64757261626c6521";
