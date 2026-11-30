/**
 * Whether a request carries Acme's report token as a bearer token.
 *
 * The report and `POST /tick` are behind the token the stack was deployed
 * with (`ACME_REPORT_TOKEN`). The two are compared as SHA-256 digests in
 * constant time, so neither the comparison's length nor where it stops says
 * anything about the token.
 */
import { Effect, Redacted } from "effect";
import { Digest, Mac } from "effect/crypto";

const encoder = new TextEncoder();

/** The token an `Authorization` header carries, if it carries one. */
export const fromHeader = (header: string | undefined): string | null => {
  const match = header === undefined ? null : /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1]?.trim() ?? null;
};

/** Whether `header` carries `token`. */
export const matches = Effect.fn("BearerToken.matches")(function* (
  header: string | undefined,
  token: Redacted.Redacted<string>,
) {
  const given = fromHeader(header);
  if (given === null) {
    return false;
  }
  const digest = yield* Digest.Digest;
  const [a, b] = yield* Effect.all([
    digest.digest(Digest.sha256, encoder.encode(given)),
    digest.digest(Digest.sha256, encoder.encode(Redacted.value(token))),
  ]);
  return Mac.timingSafeEqual(a, b);
});
