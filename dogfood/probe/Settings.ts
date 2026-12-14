/** Dedicated environment and signed sink. Production hosts and routes cannot
 * be overridden by a trigger or supplied through deployment configuration. */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Config, Effect, Redacted, Result, Schema } from "effect";

export const stripe = Presets.resolve("stripe");
export const standard = Presets.resolve("standard-webhooks");
const slug = Schema.String.check(
  Schema.isPattern(/^[0-9abcdefghjkmnpqrstvwxyz]{12}$/),
);
const strong = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{32,256}$/));
export const opaque = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/),
);
export const refresh = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
);
const source = Schema.String.check(
  Schema.isPattern(/^whsec_[A-Za-z0-9_-]{32,256}$/),
);

export const read = Effect.gen(function* () {
  const environmentId = yield* Config.schema(
    EnvironmentId,
    "MCP_PROBE_ENVIRONMENT_ID",
  );
  const address = yield* Config.Redacted("MCP_PROBE_SLUG");
  const version = yield* Config.Number("MCP_PROBE_ROUTING_VERSION");
  const client = yield* Config.Redacted("MCP_PROBE_CLIENT_ID");
  const seed = yield* Config.Redacted("MCP_PROBE_REFRESH_TOKEN");
  const key = yield* Config.Redacted("MCP_PROBE_ENCRYPTION_KEY");
  const runner = yield* Config.Redacted("MCP_PROBE_RUNNER_TOKEN");
  const secret = yield* Config.Redacted("MCP_PROBE_SOURCE_SECRET");
  const destination = yield* Config.Redacted("MCP_PROBE_DESTINATION_SECRET");
  const sender = stripe.key(secret, "current");
  const sink = standard.key(destination, "current");
  if (
    !Schema.is(slug)(Redacted.value(address)) ||
    !Schema.is(Schema.Int.check(Schema.isGreaterThan(0)))(version) ||
    !Schema.is(opaque)(Redacted.value(client)) ||
    !Schema.is(refresh)(Redacted.value(seed)) ||
    !Schema.is(strong)(Redacted.value(key)) ||
    !Schema.is(strong)(Redacted.value(runner)) ||
    Redacted.value(key) === Redacted.value(runner) ||
    !Schema.is(source)(Redacted.value(secret)) ||
    Redacted.value(secret) === Redacted.value(destination) ||
    Result.isFailure(sender) ||
    Result.isFailure(sink) ||
    !Redacted.value(destination).startsWith("whsec_") ||
    Redacted.value(sink.success.bytes).length !== 32
  )
    return yield* Effect.die("Invalid isolated MCP probe settings.");
  return {
    environmentId,
    address,
    version,
    client,
    seed,
    key,
    runner,
    sender: sender.success,
    sink: sink.success,
  };
});
export type Settings = Effect.Success<typeof read>;
