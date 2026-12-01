/**
 * `DeliveryHistory` on the environment database: the change log's rows
 * about a request and its deliveries (`ChangeLog.forSubjects`), read as the
 * delivery context's events.
 *
 * A row is decoded with the Schema it was written with, which only ever
 * grows by optional fields, so a row written by older code reads. A row
 * of a kind this build does not know (none is written about a request or
 * a delivery by another context) is passed over rather than failing the
 * read; one of a kind it knows that does not decode is our own wire
 * format broken, a defect.
 */
import { DeliveryHistory } from "@durablehooks/delivery/application/DeliveryHistory";
import { DeliveryEvent } from "@durablehooks/delivery/domain/DeliveryEvent";
import { Effect, Layer, Schema } from "effect";
import * as ChangeLog from "./ChangeLog.ts";
import { Database } from "./Database.ts";

const kinds: ReadonlySet<string> = new Set(
  DeliveryEvent.members.map((member) => member.identifier),
);

const decodeEvent = Schema.decodeUnknownEffect(
  Schema.toCodecJson(DeliveryEvent),
);

export const layer = Layer.effect(
  DeliveryHistory,
  Effect.gen(function* () {
    const db = yield* Database;
    const about = Effect.fn("DeliveryHistory.about")(
      function* (subjects: ReadonlyArray<string>) {
        const rows = yield* ChangeLog.forSubjects(subjects);
        return yield* Effect.forEach(
          rows.filter((row) => kinds.has(row.kind)),
          (row) => decodeEvent(row.payload).pipe(Effect.orDie),
        );
      },
      Effect.provideService(Database, db),
    );
    return DeliveryHistory.of({ about });
  }),
);
