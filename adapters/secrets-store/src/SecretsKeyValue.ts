/**
 * How a secrets key is written as text in the Secrets Store: its 32 bytes
 * in hexadecimal, 64 characters, which is how the bootstrap stack writes
 * what it generates (`bootstrap/src/KeptKey.ts`). The Worker reads it back
 * to bytes here, and refuses anything else rather than encrypt under a key
 * of the wrong length. A restore reads an offline copy the same way.
 *
 * Also the keys a local stack makes when none is given: a fixed value per
 * version, so `alchemy dev`, the integration tests and the end-to-end
 * stacks need no variable set, an environment's secrets survive restarting
 * a local stack, and a test that runs two versions runs two keys. They are
 * in this file for everyone to read, so they protect nothing, and only a
 * local stack ever uses them: a deployed stage looks its keys up in the
 * account (`AccountSecret`), where only the bootstrap stack's random ones
 * are.
 */
import { Option, Result } from "effect";
import { Hex } from "effect/encoding";
import { keyBytes } from "./SecretsKeySecretName.ts";

const hex = (text: string) =>
  [...new TextEncoder().encode(text)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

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

/**
 * A version's key on every local stack started without its variable:
 * version 1's is `local-only-not-a-secret-durable!` in hexadecimal, as it
 * was before the key had versions, and every later one's spells its
 * version (`local-only-not-a-secret-key-0002`), so no two are the same.
 */
export const developmentKey = (version: number): string =>
  version === 1
    ? "6c6f63616c2d6f6e6c792d6e6f742d612d7365637265742d64757261626c6521"
    : hex(`local-only-not-a-secret-key-${String(version).padStart(4, "0")}`);
