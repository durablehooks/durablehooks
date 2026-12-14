/** OAuth grants live in the directory alongside the original browser session.
 * Every credential exchange is a conditional write. Revocation, session loss
 * and environment deletion all stop the next use, including an approval. */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { and, desc, eq, exists, gt, isNotNull, lt, ne, or } from "drizzle-orm";
import { Clock, Effect, Schema } from "effect";
import { session } from "./authTables.ts";
import { ControlDatabase } from "./ControlDatabase.ts";
import {
  mcpClients as clients,
  mcpGrants as grants,
  mcpOperations as operations,
} from "./schema.ts";

export const register = Effect.fn("McpGrants.register")(function* (
  client: typeof clients.$inferInsert,
) {
  const db = yield* ControlDatabase;
  yield* db.insert(clients).values(client);
  yield* db
    .delete(clients)
    .where(lt(clients.expiresAt, yield* Clock.currentTimeMillis));
}, failAs("McpGrants.register"));

export const registered = Effect.fn("McpGrants.registered")(function* (
  id: string,
) {
  const db = yield* ControlDatabase;
  const [row] = yield* db
    .select()
    .from(clients)
    .where(
      and(
        eq(clients.id, id),
        gt(clients.expiresAt, yield* Clock.currentTimeMillis),
      ),
    );
  if (!row) return undefined;
  return {
    name: row.name,
    redirects: yield* Schema.decodeEffect(
      Schema.fromJsonString(Schema.Array(Schema.String)),
    )(row.redirects),
  };
}, failAs("McpGrants.registered"));

const projection = {
  id: grants.id,
  userId: grants.userId,
  environmentId: grants.environmentId,
  scopes: grants.scopes,
  clientName: grants.clientName,
  expiresAt: grants.expiresAt,
};
const Grant = Schema.Struct({
  id: Schema.String,
  userId: UserId,
  environmentId: EnvironmentId,
  scopes: Schema.fromJsonString(Schema.Array(Schema.String)),
  clientName: Schema.String,
  expiresAt: Schema.Number,
});
export type Grant = typeof Grant.Type;
const decode = Schema.decodeUnknownEffect(Schema.UndefinedOr(Grant));

// Better Auth stores dates as ISO strings. Never read its session token.
export const live = (db: ControlDatabase["Service"], now: number) =>
  and(
    gt(grants.expiresAt, now),
    exists(
      db
        .select({ id: session.id })
        .from(session)
        .where(
          and(
            eq(session.id, grants.sessionId),
            eq(session.userId, grants.userId),
            gt(session.expiresAt, new Date(now).toISOString()),
          ),
        ),
    ),
  );

export const issue = Effect.fn("McpGrants.issue")(function* (
  grant: typeof grants.$inferInsert,
) {
  const db = yield* ControlDatabase;
  const now = yield* Clock.currentTimeMillis;
  yield* db
    .delete(grants)
    .where(
      or(
        lt(grants.expiresAt, now),
        and(isNotNull(grants.code), lt(grants.codeExpiresAt, now)),
      ),
    );
  yield* db.insert(grants).values(grant);
}, failAs("McpGrants.issue"));

type Proof =
  | { code: string; redirect: string; challenge: string }
  | { family: string; refresh: string };
export const exchange = Effect.fn("McpGrants.exchange")(function* (
  clientId: string,
  resource: string,
  proof: Proof,
  next: {
    access: string;
    accessExpiresAt: number;
    family: string;
    refresh: string;
  },
) {
  const db = yield* ControlDatabase;
  const now = yield* Clock.currentTimeMillis;
  const matching = and(
    eq(grants.clientId, clientId),
    eq(grants.resource, resource),
  );
  const [updated] = yield* db
    .update(grants)
    .set({ ...next, code: null })
    .where(
      and(
        matching,
        live(db, now),
        "code" in proof
          ? and(
              eq(grants.code, proof.code),
              gt(grants.codeExpiresAt, now),
              eq(grants.challenge, proof.challenge),
              eq(grants.redirect, proof.redirect),
            )
          : and(
              eq(grants.family, proof.family),
              eq(grants.refresh, proof.refresh),
            ),
      ),
    )
    .returning(projection);
  // A correct secret family identifier plus a stale nonce means an old
  // refresh token was reused. End the family, including its newest token.
  if (!updated && "family" in proof)
    yield* db
      .delete(grants)
      .where(
        and(
          matching,
          eq(grants.family, proof.family),
          ne(grants.refresh, proof.refresh),
        ),
      );
  return yield* decode(updated);
}, failAs("McpGrants.exchange"));

export const find = Effect.fn("McpGrants.find")(function* (
  key: { access: string } | { id: string },
  resource: string,
) {
  const db = yield* ControlDatabase;
  const now = yield* Clock.currentTimeMillis;
  const [row] = yield* db
    .select(projection)
    .from(grants)
    .where(
      and(
        live(db, now),
        eq(grants.resource, resource),
        isNotNull(grants.access),
        "access" in key
          ? and(eq(grants.access, key.access), gt(grants.accessExpiresAt, now))
          : eq(grants.id, key.id),
      ),
    );
  return yield* decode(row);
}, failAs("McpGrants.find"));

export const revoke = Effect.fn("McpGrants.revoke")(function* (
  key:
    { userId: UserId; grantId: string } | { clientId: string; digest: string },
) {
  const db = yield* ControlDatabase;
  yield* db
    .delete(grants)
    .where(
      "userId" in key
        ? and(eq(grants.id, key.grantId), eq(grants.userId, key.userId))
        : and(
            eq(grants.clientId, key.clientId),
            or(eq(grants.access, key.digest), eq(grants.refresh, key.digest)),
          ),
    );
}, failAs("McpGrants.revoke"));

export const list = Effect.fn("McpGrants.list")(function* (userId: UserId) {
  const db = yield* ControlDatabase;
  const now = yield* Clock.currentTimeMillis;
  const connected = yield* db
    .select({ ...projection, redirect: grants.redirect })
    .from(grants)
    .where(
      and(
        eq(grants.userId, userId),
        live(db, now),
        or(isNotNull(grants.access), gt(grants.codeExpiresAt, now)),
      ),
    )
    .orderBy(desc(grants.expiresAt));
  const activity = yield* db
    .select({
      tool: operations.tool,
      state: operations.state,
      createdAt: operations.createdAt,
      environmentId: operations.environmentId,
      clientName: operations.clientName,
    })
    .from(operations)
    .where(eq(operations.userId, userId))
    .orderBy(desc(operations.createdAt))
    .limit(50);
  return {
    connected: yield* Schema.decodeUnknownEffect(
      Schema.Array(Schema.Struct({ ...Grant.fields, redirect: Schema.String })),
    )(connected),
    activity,
  };
}, failAs("McpGrants.list"));
