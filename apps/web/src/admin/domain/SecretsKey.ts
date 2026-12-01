/**
 * The secrets key in words, and a pass of re-encrypting every environment
 * as the Secrets key screen keeps it: what a key is used for, why an
 * environment could not be asked, the totals of the pages done so far, and
 * what a pass that ended means for retiring an older version
 * (docs/signatures.md, "The secrets key's life").
 *
 * A pass is what the operator started: its reason, sent with every page,
 * where the next page starts, and the totals. It is the screen's Model, so
 * it is plain data, and these functions are pure.
 */
import {
  OperatorNotAskedReason,
  type OperatorResealPage,
} from "@durablehooks/api/AdminApi";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Reason } from "@durablehooks/tenancy/domain/OperatorAction";
import { Schema } from "effect";

/** What the screen reads the fingerprint against: the offline copy's. */
export const offlineCopyCommand = "bun run bootstrap:key";

/** Where retiring a version is written down, for whoever runs the service. */
export const retiringDoc = "docs/signatures.md, “The secrets key's life”";

export const Pass = Schema.Struct({
  /** The operator's reason, logged with every page. */
  reason: Reason,
  /** Whether a page is being asked for now. */
  running: Schema.Boolean,
  /** Where the next page starts: `null` for the first. */
  after: Schema.NullOr(EnvironmentId),
  /** Whether the last page has been done. */
  finished: Schema.Boolean,
  pages: Schema.Int,
  asked: Schema.Int,
  resealed: Schema.Int,
  unreadable: Schema.Array(
    Schema.Struct({ environmentId: EnvironmentId, count: Schema.Int }),
  ),
  notAsked: Schema.Array(
    Schema.Struct({
      environmentId: EnvironmentId,
      reason: OperatorNotAskedReason,
    }),
  ),
  /** Why the last page asked for failed, until it is asked again. */
  failure: Schema.NullOr(Schema.String),
});
export type Pass = typeof Pass.Type;

/** A pass about to ask its first page. */
export const started = (reason: Reason): Pass => ({
  reason,
  running: true,
  after: null,
  finished: false,
  pages: 0,
  asked: 0,
  resealed: 0,
  unreadable: [],
  notAsked: [],
  failure: null,
});

/** The pass with one more page done. */
export const withPage = (pass: Pass, page: OperatorResealPage): Pass => ({
  ...pass,
  running: page.next !== null,
  after: page.next,
  finished: page.next === null,
  pages: pass.pages + 1,
  asked: pass.asked + page.asked,
  resealed: pass.resealed + page.resealed,
  unreadable: [...pass.unreadable, ...page.unreadable],
  notAsked: [...pass.notAsked, ...page.notAsked],
  failure: null,
});

/** The pass stopped by a page that failed; it can go on from there. */
export const stopped = (pass: Pass, message: string): Pass => ({
  ...pass,
  running: false,
  failure: message,
});

/** The pass going on from where it stopped. */
export const resumed = (pass: Pass): Pass => ({
  ...pass,
  running: true,
  failure: null,
});

/** Why an environment could not be asked, as a few words. */
export const notAskedWords = (
  reason: typeof OperatorNotAskedReason.Type,
): string => {
  switch (reason) {
    case "unreachable":
      return "Did not answer";
    case "key-unavailable":
      return "A key it needed could not be read";
    case "storage":
      return "Its storage failed";
  }
};

/** A version, as the screen names it: "version 2". */
const versionText = (sealing: number | null) =>
  sealing === null ? "the sealing version" : `version ${sealing}`;

/**
 * What a finished pass means, in words an operator acts on: everything is
 * under the sealing version and an older one can be retired; or it moved
 * some, and one more pass will say so; or some environments are not done,
 * and why. `null` while the pass has not finished.
 */
export const outcome = (
  pass: Pass,
  sealing: number | null,
): {
  readonly tone: "success" | "warning";
  readonly title: string;
  readonly text: string;
} | null => {
  if (!pass.finished) {
    return null;
  }
  const version = versionText(sealing);
  const unread = pass.unreadable.length;
  const unasked = pass.notAsked.length;
  if (unread > 0 || unasked > 0) {
    const parts = [
      unread > 0 &&
        `${unread === 1 ? "1 environment holds" : `${unread} environments hold`} secrets that did not decrypt`,
      unasked > 0 &&
        `${unasked === 1 ? "1 environment" : `${unasked} environments`} could not be asked`,
    ].filter((part): part is string => part !== false);
    return {
      tone: "warning",
      title: "Not every environment is done",
      text: `${parts.join(", and ")}. An older version cannot be retired until each is put right and a pass finds nothing left.`,
    };
  }
  if (pass.resealed > 0) {
    return {
      tone: "success",
      title: `Re-encrypted under ${version}`,
      text: `Run it again to make sure: when a pass finds nothing to re-encrypt, every environment's secrets are under ${version}, and an older version can be retired.`,
    };
  }
  return {
    tone: "success",
    title: `Every environment's secrets are under ${version}`,
    text: `Nothing was left to re-encrypt, nothing was unreadable, and every environment answered. An older version can be retired: ${retiringDoc} says how.`,
  };
};
