/**
 * `dh verify`: checks a webhook's signature on this machine, as the
 * service would, with no service and no account. A person gives the
 * headers and the body as `dh send` takes them (`-H`, `-d`), the preset
 * with `--as`, and the secret.
 *
 * The secret is never an argument, which would leave it in the shell's
 * history: it is read from the environment variable `--secret-env` names,
 * or asked for without echo when someone is at the keyboard. It stays
 * `Redacted` until the pattern makes its key.
 *
 * Stdout is the result: each step and the verdict, or with `--json` the
 * check as its Schema encodes it. A check that fails exits 1. What is
 * printed is decided in `Verify.ts`.
 */
import { Check } from "@durablehooks/signatures/domain/Check";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Config, DateTime, Effect, Layer, Option, Result } from "effect";
import { Command, Flag, Prompt } from "effect/cli";
import { Mac, SecureRandom } from "effect/crypto";
import * as Body from "../Body.ts";
import { show } from "../Dh.ts";
import * as Send from "../Send.ts";
import * as Verify from "../Verify.ts";

/** WebCrypto, which Bun has, as a Worker does. */
const Crypto = Mac.layerWebCrypto.pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);

/** Whether a person is at the keyboard to be asked for the secret. */
const interactive = Effect.sync(
  () => process.stdin.isTTY === true && process.stdout.isTTY === true,
);

/** The secret: from `--secret-env`, else asked for without echo. */
const secretOf = Effect.fnUntraced(function* (
  variable: Option.Option<string>,
  preset: Presets.PresetName,
) {
  if (Option.isSome(variable)) {
    const name = variable.value;
    return yield* Config.Redacted(name).pipe(
      Effect.mapError(() => Verify.unsetVariable(name)),
    );
  }
  if (!(yield* interactive)) {
    return yield* Verify.noSecret;
  }
  const { title, secret } = Presets.presetOf(preset);
  return yield* Prompt.Hidden({
    message: `${title} ${secret.label.toLowerCase()} (${secret.looksLike})`,
  }).pipe(Effect.mapError(() => Verify.noSecret));
});

export const verify = Command.make(
  "verify",
  {
    as: Flag.String("as").pipe(
      Flag.withDescription(
        `The provider whose scheme to check with: ${Presets.presetNames.join(", ")}`,
      ),
    ),
    secretEnv: Flag.String("secret-env").pipe(
      Flag.withDescription(
        "The environment variable that holds the secret. Without it, the secret is asked for, without echo",
      ),
      Flag.optional,
    ),
    data: Flag.String("data").pipe(
      Flag.withAlias("d"),
      Flag.withDescription(
        "The body exactly as it arrived: text, @file to read a file, or - to read standard input",
      ),
    ),
    header: Flag.String("header").pipe(
      Flag.withAlias("H"),
      Flag.withDescription(
        'A header that arrived with it, as "name: value". Repeat it for more',
      ),
      Flag.atLeast(0),
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription(
        "When the webhook arrived, as an ISO time such as 2025-01-01T12:00:00Z. Now when absent",
      ),
      Flag.optional,
    ),
  },
  Effect.fn(function* ({ as, secretEnv, data, header, at }) {
    const name = yield* Effect.fromResult(Verify.presetName(as));
    const arrived = yield* Effect.fromResult(
      Verify.arrivedAt(at, yield* DateTime.now),
    );
    const headers = yield* Effect.fromResult(Send.headers(header));
    const body = yield* Body.read(Send.bodySource(data), Effect.succeed(""));
    const scheme = Presets.resolve(name);
    const secret = yield* secretOf(secretEnv, name);
    const made = scheme.key(secret, "current");
    if (Result.isFailure(made)) {
      return yield* new Verify.VerifyUsage({ message: made.failure.message });
    }
    const check = yield* scheme
      .verify({ headers, body }, [made.success], arrived)
      .pipe(Effect.provide(Crypto));
    yield* show(Check, check, (shown) => Verify.report(shown, scheme));
    if (!check.verified) {
      // The report is the result, on stdout; the exit code says it failed.
      yield* Effect.sync(() => void (process.exitCode = 1));
    }
  }),
).pipe(
  Command.withDescription(
    "Check a webhook's signature as the service would, on this machine, and say each step",
  ),
);
