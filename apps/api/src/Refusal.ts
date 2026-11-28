/**
 * A refusal outside the `HttpApi` router, in the shape and status the API
 * gives the same kind of error inside it: the JSON form of the error's
 * Schema. The relay's upgrade route answers with these, so a client reads
 * one the same way wherever it came from.
 */
import { Effect, Schema } from "effect";
import { HttpServerResponse } from "effect/http";

export const refusal = <S extends Schema.Top>(
  schema: S,
  error: S["Type"],
  status: number,
) =>
  Schema.encodeEffect(Schema.toCodecJson(schema))(error).pipe(
    // Our own Schema failing to encode our own value is a defect.
    Effect.orDie,
    Effect.flatMap((body) => HttpServerResponse.json(body, { status })),
    Effect.orDie,
  );
