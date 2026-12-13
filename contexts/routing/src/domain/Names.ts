/**
 * The names routing is written in. A source and a destination are known by a
 * short name a person chose, because routing is something people read and
 * write: `stripe` goes to `billing`.
 */
import { Option, Schema } from "effect";

const namePattern = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** What a name may be, in words: every refusal of one says it this way. */
export const nameRule =
  "lower-case letters, digits, - or _, starting with a letter or digit, at most 63 characters";

const Name = Schema.String.check(
  Schema.isPattern(namePattern, {
    message: `Expected a name of ${nameRule}`,
  }),
);

/**
 * Where webhooks come from. It is the first segment of the ingest path after
 * the environment: a sender posting to `/in/<environment>/stripe` is the
 * source `stripe`.
 */
export const SourceName = Name.pipe(Schema.brand("SourceName"));
export type SourceName = typeof SourceName.Type;

/** Where webhooks are sent on to. */
export const Recipient = Name.pipe(Schema.brand("Recipient"));
export type Recipient = typeof Recipient.Type;
export const Topic = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),
);

// A dot cannot occur in an ingest source or a legacy destination. Keep
// signing keys and historical deliveries scoped to one recipient forever.
export const DestinationName = Schema.Union([
  Name,
  Schema.String.check(
    Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,62}\.[a-z0-9][a-z0-9_-]{0,62}$/),
  ),
]).pipe(Schema.brand("DestinationName"));
export type DestinationName = typeof DestinationName.Type;

const decodeSourceName = Schema.decodeUnknownOption(SourceName);

/**
 * The source a request path names: its first segment, when that is a
 * well-formed name. `/stripe/events` is `stripe`; `/` names no source.
 */
export const sourceOf = (path: string): Option.Option<SourceName> =>
  decodeSourceName(path.split("/")[1]);
