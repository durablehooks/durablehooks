/**
 * What ingest answers a webhook it stored, as the documentation gives it
 * (`/docs/receiving`): the request's identifier, and one delivery per
 * destination its source is connected to. `dh send --json` prints the same.
 *
 * Every journey that sends a webhook reads it, so it is written once, with
 * its own small schema, as a journey's expectations are.
 */
import { Effect, Schema } from "effect";
import type { Answer } from "../acme/Wire.ts";

export const Accepted = Schema.Struct({
  id: Schema.String,
  deliveries: Schema.Array(Schema.String),
});
export type Accepted = typeof Accepted.Type;

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Accepted));

/** Ingest did not store the webhook: it answered something else. */
export class NotAccepted extends Schema.TaggedError<NotAccepted>()(
  "NotAccepted",
  { message: Schema.String },
) {}

/** One answer ingest gave, read as a stored webhook. */
export const ofAnswer = (answer: Answer | undefined) =>
  answer !== undefined && "status" in answer && answer.status === 200
    ? decode(answer.body).pipe(
        Effect.mapError(
          (error) =>
            new NotAccepted({
              message: `ingest answered 200 with a body that is not a stored webhook's: ${error.message}`,
            }),
        ),
      )
    : Effect.fail(
        new NotAccepted({
          message: `ingest did not store the webhook: ${JSON.stringify(answer)}`,
        }),
      );

/** The first answer to an emit, read as a stored webhook. */
export const of = (emitted: { readonly answers: ReadonlyArray<Answer> }) =>
  ofAnswer(emitted.answers[0]);
