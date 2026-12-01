/**
 * Loads a config file and checks it.
 *
 * The file's types help while it is written; this is the check that counts.
 * Whatever the file exports is decoded with the Schema the API takes
 * routing with: the routing context's own, with each source's `verify`
 * checked against the registry (`SourcesVerify.ts`), so `dh apply` refuses
 * exactly what the environment would refuse, before it asks.
 */
import { CheckedRoutingDefinition } from "@durablehooks/api/SourcesVerify";
import { Effect, Predicate, Schema } from "effect";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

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

  if (!(yield* Effect.promise(() => Bun.file(absolute).exists()))) {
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
  return yield* decodeDefinition(module.default).pipe(
    Effect.mapError((error) => fail(error.message)),
  );
});
