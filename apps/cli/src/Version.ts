/**
 * Which `dh` this is. The package's build (`scripts/BuildPackage.ts`)
 * writes the version of `apps/cli/package.json` in, by replacing
 * `DH_VERSION`; run from the source, nothing replaces it, and `dh` is a
 * development build.
 *
 * Only a release asks npm whether a newer one exists (`UpdateCheck.ts`): a
 * development build is never told to update, and never asks.
 */

/** Replaced by the build with the version, as a string literal. */
declare const DH_VERSION: string | undefined;

/** The version the package was built as; `undefined` from the source. */
export const released: string | undefined =
  typeof DH_VERSION === "string" ? DH_VERSION : undefined;

/** What `dh --version` says. */
export const version: string = released ?? "0.0.0-dev";
