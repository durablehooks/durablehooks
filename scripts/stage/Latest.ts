/**
 * Which version `latest` should install, from what the registry says about
 * the package. npm moves a tag to whatever was approved last, so a release
 * is staged under `next` and only this decides `latest`: the newest version
 * that is on npm and not deprecated. Deprecating a bad release is therefore
 * how `latest` goes back to the one before it.
 */
import { Array as Arr, Effect, Option, Schedule, Schema, SemVer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { DistTags } from "./StagedVersion.ts";

/** A version `dh` releases: npm's own `0.0.0-stage` placeholder is not one. */
const Release = Schema.String.check(
  Schema.isPattern(/^0\.0\.(?:0|[1-9]\d*)$/),
).pipe(Schema.decodeTo(Schema.SemVerFromString));

const decodeRelease = Schema.decodeUnknownOption(Release);

/** What `https://registry.npmjs.org/<package>` says, as far as it is used. */
export const Packument = Schema.Struct({
  "dist-tags": DistTags,
  versions: Schema.Record(
    Schema.String,
    // An empty message is how npm undoes a deprecation.
    Schema.Struct({ deprecated: Schema.optionalKey(Schema.Unknown) }),
  ),
});
export type Packument = typeof Packument.Type;

export class LatestUnknown extends Schema.TaggedError<LatestUnknown>()(
  "LatestUnknown",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

/** The newest release on npm that is not deprecated. */
const newest = (packument: Packument): Option.Option<SemVer.SemVer> =>
  Arr.last(
    Arr.sort(
      Arr.getSomes(
        Object.entries(packument.versions).map(([name, { deprecated }]) =>
          deprecated ? Option.none() : decodeRelease(name),
        ),
      ),
      SemVer.Order,
    ),
  );

/** The version to point `latest` at, or none when it is right already. */
export const toPromote = (
  packument: Packument,
): Effect.Effect<Option.Option<string>, LatestUnknown> =>
  Option.match(newest(packument), {
    onNone: () =>
      Effect.fail(
        new LatestUnknown({
          reason:
            "No release on npm is fit for latest: every one is deprecated.",
        }),
      ),
    onSome: (version) => {
      const current = packument["dist-tags"]["latest"];
      return Effect.succeed(
        current !== undefined && SemVer.Equivalence(current, version)
          ? Option.none()
          : Option.some(SemVer.format(version)),
      );
    },
  });

/**
 * What npm says now. Its CDN keeps an answer for five minutes whatever the
 * request's own cache headers say, long enough to miss a version just
 * approved or deprecated, so every read asks for an address of its own.
 */
export const read = Effect.suspend(() =>
  HttpClient.get("https://registry.npmjs.org/durablehooks", {
    urlParams: { fresh: crypto.randomUUID() },
  }),
).pipe(
  Effect.flatMap(HttpClientResponse.filterStatusOk),
  Effect.flatMap(HttpClientResponse.schemaBodyJson(Packument)),
);

/** npm lists a version some time after it was approved: give it 10 minutes. */
const untilListed = { schedule: Schedule.spaced("10 seconds"), times: 60 };

/**
 * Reads the package until it lists `expected`, the version just approved,
 * and says what to promote. With none expected, one read decides.
 */
export const decide = <E, R>(
  read: Effect.Effect<Packument, E, R>,
  expected: Option.Option<string>,
): Effect.Effect<Option.Option<string>, E | LatestUnknown, R> =>
  read.pipe(
    Effect.filterOrFail(
      (packument) =>
        Option.isNone(expected) ||
        Object.hasOwn(packument.versions, expected.value),
      () =>
        new LatestUnknown({
          reason: `npm does not list ${Option.getOrElse(expected, () => "")} yet.`,
        }),
    ),
    Effect.retry(untilListed),
    Effect.flatMap(toPromote),
  );
