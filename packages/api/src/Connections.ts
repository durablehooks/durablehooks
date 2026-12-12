/**
 * Connecting one source to one destination through the API
 * (`POST /v1/environments/:environmentId/routing/connections`), as it
 * takes it: plain strings, read by the API Worker with `read` after
 * access, so a name that is not one is answered 400 with
 * `InvalidConnection`, naming the field and saying what a name may be, and
 * a URL that is not one with `InvalidDestination`: a Schema refusing them
 * would answer an empty 400.
 *
 * Whether this deployment sends to the URL is the API Worker's to check,
 * as at apply (`DestinationAddress.refusal`), since only it is given the
 * setting.
 */
import { InvalidDestination } from "@durablehooks/routing/application/InvalidDestination";
import type { ConnectRequest } from "@durablehooks/routing/domain/Connect";
import {
  DestinationName,
  nameRule,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { DestinationUrl } from "@durablehooks/routing/domain/RoutingDefinition";
import { Option, Result, Schema } from "effect";

/** A source or destination named with what is not a name. */
export class InvalidConnection extends Schema.TaggedError<InvalidConnection>()(
  "InvalidConnection",
  {
    field: Schema.Literals(["source", "destination"]),
    message: Schema.String,
  },
) {}

/** What the endpoint takes. */
export const ConnectPayload = Schema.Struct({
  /** The source whose webhooks to send: `/in/<environment>/<source>`. */
  source: Schema.String,
  /** The destination to send them to, by name. */
  destination: Schema.String,
  /**
   * Where the destination is, to add it when routing has none of this
   * name. For one it has, absent or its own URL.
   */
  url: Schema.optionalKey(Schema.String),
  /** For a destination added: a machine running `dh listen` sends to it. */
  via: Schema.optionalKey(Schema.Literal("listen")),
});
export type ConnectPayload = typeof ConnectPayload.Type;

const decodeSource = Schema.decodeUnknownOption(SourceName);
const decodeDestination = Schema.decodeUnknownOption(DestinationName);
const decodeUrl = Schema.decodeUnknownOption(DestinationUrl);

const notAName = (field: "source" | "destination", given: string) =>
  new InvalidConnection({
    field,
    message: `${JSON.stringify(given)} is not a ${field} name. Use ${nameRule}.`,
  });

/** The connection asked for, read; or the first thing in it refused. */
export const read = (
  payload: ConnectPayload,
): Result.Result<
  Omit<ConnectRequest, "verify" | "exclusive">,
  InvalidConnection | InvalidDestination
> => {
  const source = decodeSource(payload.source);
  if (Option.isNone(source)) {
    return Result.fail(notAName("source", payload.source));
  }
  const destination = decodeDestination(payload.destination);
  if (Option.isNone(destination)) {
    return Result.fail(notAName("destination", payload.destination));
  }
  if (payload.url === undefined) {
    return Result.succeed({
      source: source.value,
      destination: destination.value,
      ...(payload.via === undefined ? {} : { via: payload.via }),
    });
  }
  const url = decodeUrl(payload.url);
  if (Option.isNone(url)) {
    return Result.fail(
      new InvalidDestination({
        destination: destination.value,
        field: "url",
        message:
          "Not an http or https URL. Give the whole address, such as https://example.com/webhooks.",
      }),
    );
  }
  return Result.succeed({
    source: source.value,
    destination: destination.value,
    url: url.value,
    ...(payload.via === undefined ? {} : { via: payload.via }),
  });
};
