/** First-owner setup on the self-hosted control database. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { RuntimeContext } from "alchemy";
import { Control } from "./ControlDatabaseResource.ts";
import * as RetryingD1 from "./RetryingD1.ts";
import type { Organizations } from "./WorkspaceRepositoryD1.ts";
import type { UserId } from "@durablehooks/tenancy/domain/UserId";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { and, eq } from "drizzle-orm";
import { DateTime, Effect, Option } from "effect";
import type { ControlDatabase } from "./ControlDatabase.ts";
import { organization, user } from "./authTables.ts";

export const occupied = Effect.fn("SingleWorkspace.occupied")(function* (
  db: ControlDatabase["Service"],
) {
  const rows = yield* db
    .select({ id: organization.id })
    .from(organization)
    .limit(1);
  return rows.length > 0;
}, failAs("SingleWorkspace.occupied"));

export const verifiedEmail = Effect.fn("SingleWorkspace.verifiedEmail")(
  function* (db: ControlDatabase["Service"], id: UserId) {
    const [row] = yield* db
      .select({ email: user.email })
      .from(user)
      .where(and(eq(user.id, id), eq(user.emailVerified, 1)))
      .limit(1);
    return Option.fromNullishOr(row?.email);
  },
  failAs("SingleWorkspace.verifiedEmail"),
);

/** Better Auth normally writes these rows separately. Native D1 batches
 * roll back both inserts if either fails, including a competing first
 * owner losing the unique slug. Use the repository's fresh ULID as the
 * organization identifier and store dates as Better Auth does. */
export const insert = async <Statement>(
  db: {
    prepare(sql: string): { bind(...values: string[]): Statement };
    batch(statements: Statement[]): Promise<unknown>;
  },
  { slug: id, name, userId }: Parameters<Organizations["create"]>[0],
  at: string,
) => {
  await db.batch([
    db
      .prepare(
        "INSERT INTO organization (id,name,slug,createdAt) VALUES (?,?,'self-hosted',?)",
      )
      .bind(id, name, at),
    db
      .prepare(
        "INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,'owner',?)",
      )
      .bind(crypto.randomUUID(), id, userId, at),
  ]);
  return { id, name };
};

export const bind = Effect.gen(function* () {
  const binding = yield* Cloudflare.D1.QueryDatabase(Control);
  const create: Organizations["create"] = Effect.fn("SingleWorkspace.insert")(
    function* (input) {
      const raw = yield* binding.raw.pipe(
        Effect.provide(RuntimeContext.phantom),
      );
      const db = RetryingD1.wrap(raw);
      const at = DateTime.formatIso(yield* DateTime.now);
      return yield* Effect.tryPromise({
        try: () => insert(db, input, at),
        catch: (error) => error,
      });
    },
  );
  return { create };
});
