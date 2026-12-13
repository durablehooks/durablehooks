/**
 * An environment's sources as the API answers them
 * (`GET /environments/:id/sources`, docs/signatures.md, "The API"): each
 * source routing names or a webhook has come from in the last day, with
 * where routing sends it, how it verifies, its secret's state, the day's
 * verdicts, and how many of its webhooks are held now (`heldNow`, which
 * the dashboard's **Check N again** and `dh` read). The dashboard's
 * Sources section and `dh` read it.
 *
 * Three contexts meet here, none of which imports another: routing names
 * the sources and keeps each one's `verify` as written; the signatures
 * context reads that `verify` (a `Scheme`) and keeps the secrets; the
 * delivery context counts the verdicts. The environment's object reads all
 * three and puts them together with `overviewOf`, so the answer is one
 * call's, read at one moment. This contract has Schemas of its own for
 * each part, copied field by field, so no context's internal type is
 * passed through, and a field one of them adds reaches a client only if it
 * is added here too.
 *
 * Never a secret: a secret's last four characters, when and by whom it was
 * set, and when a previous one stops being accepted.
 */
import type { SourceVerdicts } from "@durablehooks/delivery/application/SourceVerdicts";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import type { Scheme } from "@durablehooks/signatures/domain/Scheme";
import type { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { Effect, Option, Schema } from "effect";

/** What a person is told of a preset's secret, to tell it from another. */
export const SourceSecretDescription = Schema.Struct({
  /** What the provider calls it: "Signing secret". */
  label: Schema.String,
  /** What it looks like: "whsec_...". */
  looksLike: Schema.String,
  /** Where at the provider it is found. */
  foundAt: Schema.String,
});

/** The provider a source verifies as, when it names a preset. */
export const SourcePreset = Schema.Struct({
  /** What a config file writes: "stripe". */
  name: Schema.String,
  /** The provider's own name: "Stripe". */
  title: Schema.String,
  secret: SourceSecretDescription,
});

/** How a source verifies, as routing says it. */
export const SourceVerify = Schema.Struct({
  /** What a person reads it as: the preset's name, else the pattern's. */
  scheme: Schema.String,
  /** The pattern: `hmac`, `token` or `basic`, and any added later. */
  pattern: Schema.String,
  preset: Schema.NullOr(SourcePreset),
  /** `enforce` holds what fails; `report` delivers it anyway. */
  mode: Schema.Literals(["enforce", "report"]),
  /**
   * How far a signature's timestamp may be from its arrival, in seconds:
   * `null` for a scheme that signs no timestamp.
   */
  toleranceSeconds: Schema.NullOr(Schema.Int),
  /**
   * Whether its signatures carry something that goes stale (a
   * timestamp), so a delivery carries one made fresh for the source's
   * secret.
   */
  goesStale: Schema.Boolean,
});
export type SourceVerify = typeof SourceVerify.Type;

/** A previous secret, accepted beside the current one until `acceptedUntil`. */
export const SourcePreviousSecret = Schema.Struct({
  lastFour: Schema.String,
  setAt: Schema.DateTimeUtc,
  setBy: Schema.String,
  acceptedUntil: Schema.DateTimeUtc,
});

/** A source's secret: the current one, and those still accepted beside it. */
export const SourceSecret = Schema.Struct({
  lastFour: Schema.String,
  setAt: Schema.DateTimeUtc,
  setBy: Schema.String,
  /** Newest first. */
  previous: Schema.Array(SourcePreviousSecret),
});
export type SourceSecret = typeof SourceSecret.Type;

/** The verdicts on a source's webhooks over the counted span. */
export const SourceCounts = Schema.Struct({
  /** Every webhook stored from it, whatever its verdict. */
  received: Schema.Int,
  verified: Schema.Int,
  /** Failed verification: held, or delivered anyway under `report`. */
  failed: Schema.Int,
  /** Of the failed, those held. */
  held: Schema.Int,
  /** Not checked: the source did not verify when they came. */
  unchecked: Schema.Int,
});

/** The newest webhook from a source that failed verification. */
export const SourceFailure = Schema.Struct({
  requestId: RequestId,
  at: Schema.DateTimeUtc,
  /** The reason's tag: `NoSecret`, `MissingHeader`, `NoMatch`, ... */
  reason: Schema.String,
  /** Held, or delivered anyway under `report`. */
  held: Schema.Boolean,
});

/**
 * How many of a source's webhooks are held now, whenever they arrived, up
 * to 100: "37", or with `more`, "100+". A held webhook checked again and
 * released is no longer in it, as it still is in `counts.held`.
 */
export const SourceHeldNow = Schema.Struct({
  count: Schema.Int,
  /** Whether there are more than `count`: only ever with `count` at 100. */
  more: Schema.Boolean,
});
export type SourceHeldNow = typeof SourceHeldNow.Type;

export class SourceOverview extends Schema.Class<SourceOverview>(
  "@durablehooks/api/SourceOverview",
)({
  name: Schema.String,
  /**
   * Whether routing names it, in `sources` or a connection. One it does
   * not is here only because webhooks came from it in the span.
   */
  inRouting: Schema.Boolean,
  /** The destinations routing connects it to, by name: none, sent nowhere. */
  destinations: Schema.Array(Schema.String),
  /** How it verifies; `null` when it does not. */
  verify: Schema.NullOr(SourceVerify),
  /** Its secret; `null` when none is set. */
  secret: Schema.NullOr(SourceSecret),
  counts: SourceCounts,
  /** Whenever it was, in the span or before; `null` if never. */
  lastFailure: Schema.NullOr(SourceFailure),
  /** Held now. From a server before it was said: none. */
  heldNow: SourceHeldNow.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({ count: 0, more: false })),
    Schema.withConstructorDefault(Effect.succeed({ count: 0, more: false })),
  ),
  /**
   * Of those held now, the sender's, leaving out test events made to fail
   * on purpose. `null` from a server before it was said, when every one
   * held is to be taken as the sender's.
   */
  heldFromSender: Schema.NullOr(SourceHeldNow).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
    Schema.withConstructorDefault(Effect.succeed(null)),
  ),
}) {
  /** It verifies, and has no secret: every webhook from it fails. */
  get unsecured(): boolean {
    return this.verify !== null && this.secret === null;
  }
}

export class SourcesOverview extends Schema.Class<SourcesOverview>(
  "@durablehooks/api/SourcesOverview",
)({
  /** The span `counts` cover: the last day, in whole hours. */
  from: Schema.DateTimeUtc,
  until: Schema.DateTimeUtc,
  /**
   * By name: every source routing names, and those a webhook came from in
   * the day up to fifty more, the busiest first.
   */
  sources: Schema.Array(SourceOverview),
  /**
   * How many more sources a webhook came from in the day than are listed.
   * Read as 0 from a server before it.
   */
  unlisted: Schema.Int.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(0)),
    Schema.withConstructorDefault(Effect.succeed(0)),
  ),
}) {}

/** Every source routing names: in `sources`, or in a connection. */
export const namedSources = (
  definition: RoutingDefinition,
): ReadonlyArray<string> =>
  [
    ...new Set<string>([
      ...definition.sourceNames,
      ...definition.connections.map((connection) => connection.source),
    ]),
  ].sort();

/** How a scheme verifies, in this contract's words. */
export const verifyOf = (scheme: Scheme): SourceVerify => {
  const preset = Option.getOrUndefined(scheme.preset);
  return {
    scheme: scheme.name,
    pattern: scheme.pattern,
    preset:
      preset === undefined
        ? null
        : {
            name: preset.name,
            title: preset.title,
            secret: {
              label: preset.secret.label,
              looksLike: preset.secret.looksLike,
              foundAt: preset.secret.foundAt,
            },
          },
    mode: scheme.mode,
    toleranceSeconds: scheme.toleranceSeconds ?? null,
    goesStale: scheme.goesStale,
  };
};

const secretOf = (summary: SecretSummary): SourceSecret => ({
  lastFour: summary.lastFour,
  setAt: summary.setAt,
  setBy: summary.setBy,
  previous: summary.previous.map((previous) => ({
    lastFour: previous.lastFour,
    setAt: previous.setAt,
    setBy: previous.setBy,
    acceptedUntil: previous.acceptedUntil,
  })),
});

/**
 * The sources' overview, from what each context says. `schemes` is how
 * each source routing verifies does, read from routing in force; a source
 * not in it does not verify. `verdicts` names every source of routing's
 * and every one counted, which are the entries, by name.
 */
export const overviewOf = (input: {
  readonly definition: RoutingDefinition;
  readonly schemes: ReadonlyMap<string, Scheme>;
  readonly secrets: ReadonlyArray<SecretSummary>;
  readonly verdicts: SourceVerdicts;
}): SourcesOverview => {
  const named = new Set(namedSources(input.definition));
  const secrets = new Map(
    input.secrets
      .filter((summary) => summary.kind === "source")
      .map((summary) => [summary.name, summary]),
  );
  const destinationsOf = (source: string) =>
    input.definition.connections
      .filter((connection) => connection.source === source)
      .map((connection) => connection.destination as string);
  const counted = new Map(
    input.verdicts.sources.map((entry) => [entry.source, entry]),
  );
  const names = [...new Set([...named, ...counted.keys()])].sort();
  return new SourcesOverview({
    from: input.verdicts.from,
    until: input.verdicts.until,
    unlisted: input.verdicts.unlisted,
    sources: names.map((name) => {
      const scheme = input.schemes.get(name);
      const secret = secrets.get(name);
      const verdicts = counted.get(name);
      return new SourceOverview({
        name,
        inRouting: named.has(name),
        destinations: destinationsOf(name),
        verify: scheme === undefined ? null : verifyOf(scheme),
        secret: secret === undefined ? null : secretOf(secret),
        counts: {
          received: verdicts?.received ?? 0,
          verified: verdicts?.verified ?? 0,
          failed: verdicts?.failed ?? 0,
          held: verdicts?.held ?? 0,
          unchecked: verdicts?.unchecked ?? 0,
        },
        lastFailure: verdicts?.lastFailure ?? null,
        heldNow: verdicts?.heldNow ?? { count: 0, more: false },
        heldFromSender:
          verdicts === undefined
            ? { count: 0, more: false }
            : (verdicts.heldFromSender ?? null),
      });
    }),
  });
};
