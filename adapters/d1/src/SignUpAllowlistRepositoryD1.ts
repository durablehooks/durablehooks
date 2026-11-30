/**
 * `SignUpAllowlistRepository` on the control database: the addresses
 * operators allowed to sign up. One statement per method.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { SignUpAllowlistRepository } from "@durablehooks/tenancy/application/SignUpAllowlistRepository";
import type { AddedAddress } from "@durablehooks/tenancy/domain/AllowedAddress";
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { desc, eq } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { signUpAllowlist } from "./schema.ts";

const Row = Schema.Struct({
  email: Schema.String,
  addedAt: Schema.DateTimeUtcFromMillis,
  addedByUserId: UserId,
  addedByEmail: Schema.String,
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const toAddresses = (rows: ReadonlyArray<unknown>) =>
  Effect.map(decodeRows(rows), (decoded) =>
    decoded.map((row): AddedAddress => ({
      email: row.email,
      at: row.addedAt,
      by: new Operator({ userId: row.addedByUserId, email: row.addedByEmail }),
    })),
  );

export const layer = Layer.effect(
  SignUpAllowlistRepository,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const list = Effect.fn("SignUpAllowlistRepository.list")(function* () {
      const rows = yield* db
        .select()
        .from(signUpAllowlist)
        .orderBy(desc(signUpAllowlist.addedAt), desc(signUpAllowlist.email));
      return yield* toAddresses(rows);
    }, failAs("SignUpAllowlistRepository.list"));

    const find = Effect.fn("SignUpAllowlistRepository.find")(function* (
      email: string,
    ) {
      const rows = yield* db
        .select()
        .from(signUpAllowlist)
        .where(eq(signUpAllowlist.email, email))
        .limit(1);
      return Option.fromNullishOr((yield* toAddresses(rows))[0]);
    }, failAs("SignUpAllowlistRepository.find"));

    const add = Effect.fn("SignUpAllowlistRepository.add")(function* (
      address: AddedAddress,
    ) {
      yield* db
        .insert(signUpAllowlist)
        .values({
          email: address.email,
          addedAt: DateTime.toEpochMillis(address.at),
          addedByUserId: address.by.userId,
          addedByEmail: address.by.email,
        })
        .onConflictDoNothing();
    }, failAs("SignUpAllowlistRepository.add"));

    const remove = Effect.fn("SignUpAllowlistRepository.remove")(function* (
      email: string,
    ) {
      const removed = yield* db
        .delete(signUpAllowlist)
        .where(eq(signUpAllowlist.email, email))
        .returning({ email: signUpAllowlist.email });
      return removed.length > 0;
    }, failAs("SignUpAllowlistRepository.remove"));

    return SignUpAllowlistRepository.of({ list, find, add, remove });
  }),
);
