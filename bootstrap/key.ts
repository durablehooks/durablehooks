/**
 * The secrets keys' offline copy: `bun run bootstrap:key` prints, for each
 * line of the keyring, its version, the key the bootstrap keeps for it and
 * the key's fingerprint, to be kept in a password manager. With that copy,
 * a lost state or a lost Secrets Store secret can be given its key back
 * (docs/signatures.md, "Restoring"), and the fingerprint checks the copy
 * against the key a running environment Worker actually read, without
 * showing it (the environment object's `secretsKeys`).
 *
 * Each key is read from the bootstrap's state with Alchemy's own command,
 * `alchemy state read DurablehooksBootstrap/prod/<resource>`, which prints
 * the record with its redacted values in clear. Its output is read here and
 * never shown: only the key is taken out of it (`KeyRecord`). The script
 * writes no file and logs nothing; the terminal is the only place a key is
 * printed. Arguments it is given go on to Alchemy's command, which is how
 * `bun run bootstrap:key` names the `durablehooks` profile, as the other
 * bootstrap scripts do.
 */
import * as SecretsKeyFingerprint from "@durablehooks/secrets-store/SecretsKeyFingerprint";
import { keyring } from "@durablehooks/secrets-store/SecretsKeyring";
import * as SecretsKeyValue from "@durablehooks/secrets-store/SecretsKeyValue";
import { fileURLToPath } from "node:url";
import { Console, Effect, Option, Redacted, Result } from "effect";
import { Kdf } from "effect/crypto";
import { keyFromRecord } from "./src/KeyRecord.ts";
import { keptKeyId } from "./src/SecretsKey.ts";

/** The workspace root, where `bun alchemy` is run from. */
const root = fileURLToPath(new URL("..", import.meta.url));

/** The bootstrap's stack and stage, as its state names them. */
const statePath = (version: number) =>
  `DurablehooksBootstrap/prod/${keptKeyId(version)}`;

/** What Alchemy's command printed for a version's record, unshown. */
const readRecord = (version: number) =>
  Effect.promise(async () => {
    const child = Bun.spawn(
      [
        "bun",
        "alchemy",
        "state",
        "read",
        statePath(version),
        "--config",
        "bootstrap/bootstrap.run.ts",
        ...process.argv.slice(2),
      ],
      // Its errors and prompts are the person's to see; its output is the
      // record, which holds the key, and is only read.
      { cwd: root, stdout: "pipe", stderr: "inherit", stdin: "inherit" },
    );
    const printed = await new Response(child.stdout).text();
    return { printed, code: await child.exited };
  });

const program = Effect.gen(function* () {
  const copies: Array<string> = [];
  for (const line of keyring) {
    const { printed, code } = yield* readRecord(line.version);
    const key = keyFromRecord(printed);
    if (code !== 0 || Result.isFailure(key)) {
      return yield* Effect.die(
        new Error(
          `The key of version ${line.version} could not be read from the bootstrap's state (${
            code !== 0
              ? `alchemy state read exited with ${code}`
              : Result.isFailure(key)
                ? key.failure
                : ""
          }). Has the bootstrap run since its line was added? Nothing was printed.`,
        ),
      );
    }
    const bytes = Option.getOrThrow(SecretsKeyValue.decode(key.success));
    const fingerprint = yield* SecretsKeyFingerprint.of(Redacted.make(bytes));
    copies.push(
      [
        `Version ${line.version} (${line.state})`,
        `  key:         ${key.success}`,
        `  fingerprint: ${fingerprint}`,
      ].join("\n"),
    );
  }
  yield* Console.log(
    [
      ...copies,
      "",
      "Keep each version's key and its fingerprint together in a password manager, away from this account: they are the only copy outside Cloudflare.",
      "Compare each fingerprint with the one the control plane shows for the keys the environment Worker runs with: the same fingerprint is the same key.",
    ].join("\n"),
  );
}).pipe(Effect.provide(Kdf.layerWebCrypto));

await Effect.runPromise(program);
