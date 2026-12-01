/**
 * What the secrets key's use cases answer, copied into the admin
 * contract's own Schemas field by field, as `OperatorView.ts` and
 * `UsageView.ts` copy theirs: so a field added to the tenancy context's
 * types reaches an operator only if it is added here too. Versions,
 * fingerprints, counts and environment identifiers: there is nothing
 * else to copy, and nothing of a key or a secret ever reaches here.
 */
import {
  OperatorKeyInUse,
  OperatorResealPage,
  OperatorSecretsKeys,
} from "@durablehooks/api/AdminApi";
import type {
  KeysInUse,
  ResealPage,
} from "@durablehooks/tenancy/domain/KeyRotation";

/** The keys the service runs with, as an operator is shown them. */
export const keys = (read: KeysInUse): OperatorSecretsKeys => {
  const { reading } = read;
  return new OperatorSecretsKeys({
    environments: read.environments,
    reading:
      reading._tag === "Answered"
        ? {
            _tag: "Answered",
            environmentId: reading.environmentId,
            sealing: reading.sealing,
            keys: reading.keys.map(
              (key) =>
                new OperatorKeyInUse({
                  version: key.version,
                  fingerprint: key.fingerprint,
                }),
            ),
          }
        : reading._tag === "Unanswered"
          ? { _tag: "Unanswered", asked: reading.asked, reason: reading.reason }
          : { _tag: "NoEnvironment" },
  });
};

/** One page of the walk, as an operator is shown it. */
export const page = (done: ResealPage): OperatorResealPage =>
  new OperatorResealPage({
    asked: done.asked,
    resealed: done.resealed,
    unreadable: done.unreadable.map((entry) => ({
      environmentId: entry.environmentId,
      count: entry.count,
    })),
    notAsked: done.notAsked.map((entry) => ({
      environmentId: entry.environmentId,
      reason: entry.reason,
    })),
    next: done.next,
  });
