/**
 * Loads a config file and checks it.
 *
 * The file's types help while it is written; this is the check that counts.
 * Whatever the file exports is decoded with the Schema the API takes
 * routing with: the routing context's own, with each source's `verify`
 * checked against the registry (`SourcesVerify.ts`), so `dh apply` refuses
 * exactly what the environment would refuse, before it asks.
 *
 * First, every key the file sets that routing does not take, anywhere
 * (`unknownKeys`: `source` for `sources`, `verfiy`, `timeoutSecond`), is
 * refused, each named with where it is and the keys there are. A Schema
 * drops a key it does not know, so a misspelt one would otherwise apply
 * with its setting silently missing: a source that does not verify, a
 * destination given the default timeout.
 */
import { CheckedRoutingDefinition } from "@durablehooks/api/SourcesVerify";
import { unknownKeys } from "@durablehooks/routing/domain/RoutingDefinition";
import { Effect, Predicate, Schema } from "effect";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The file `dh apply` reads when none is named. */
export const defaultPath = "durablehooks.config.ts";

/** The config file could not be used, and why. */
export class ConfigFileError extends Schema.TaggedError<ConfigFileError>()(
  "ConfigFileError",
  {
    path: Schema.String,
    message: Schema.String,
  },
) {}

const decodeDefinition = Schema.decodeUnknownEffect(CheckedRoutingDefinition);

export const load = Effect.fn("ConfigFile.load")(function* (path: string) {
  const absolute = resolve(path);
  const fail = (message: string) =>
    new ConfigFileError({ path: absolute, message });

  const exists = yield* Effect.promise(() =>
    access(absolute).then(
      () => true,
      () => false,
    ),
  );
  if (!exists) {
    return yield* fail("There is no such file.");
  }
  const module: unknown = yield* Effect.tryPromise({
    try: () => import(pathToFileURL(absolute).href),
    catch: (cause) => fail(`It could not be loaded: ${String(cause)}`),
  });
  if (!Predicate.hasProperty(module, "default")) {
    return yield* fail(
      "It has no default export. Export the config: `export default defineConfig({ ... })`.",
    );
  }
  const unknown = unknownKeys(module.default);
  if (unknown.length > 0) {
    return yield* fail(
      [
        unknown.length === 1
          ? "It sets a key routing does not take:"
          : "It sets keys routing does not take:",
        ...unknown.map((found) => `  ${found.message}`),
      ].join("\n"),
    );
  }
  return yield* decodeDefinition(module.default).pipe(
    Effect.mapError((error) => fail(error.message)),
  );
});
