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
 *
 * `verify` names a signing preset to enforce on a source this connection
 * adds, so a custom sender's route is never open before it is checked:
 * until the source's secret is set, what it sends is held. It is only ever
 * a preset's bare name or an explicit `none` to add no new check. It
 * cannot add report mode or settings. A preset no one has is refused with
 * `InvalidVerify`, as routing applied whole is. Provider setup reads only
 * `ConnectTarget`: its preset is the provider's, never the caller's.
 */
import { InvalidDestination } from "@durablehooks/routing/application/InvalidDestination";
import type { ConnectRequest } from "@durablehooks/routing/domain/Connect";
import {
  DestinationName,
  nameRule,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { DestinationUrl } from "@durablehooks/routing/domain/RoutingDefinition";
import { InvalidVerify } from "@durablehooks/signatures/application/InvalidVerify";
import {
  PresetName,
  presetNames,
} from "@durablehooks/signatures/domain/Presets";
import { Option, Result, Schema } from "effect";

/** A source or destination named with what is not a name. */
export class InvalidConnection extends Schema.TaggedError<InvalidConnection>()(
  "InvalidConnection",
  {
    field: Schema.Literals(["source", "destination"]),
    message: Schema.String,
  },
) {}

/** Where a connection goes: what both connecting and provider setup take. */
export const ConnectTarget = Schema.Struct({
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
export type ConnectTarget = typeof ConnectTarget.Type;

/**
 * Older clients drop a verification choice they do not know. Older APIs
 * ignore extra fields on the flat target. Require both parts, with the
 * target nested, so a mixed-version request fails in either direction
 * before it can create an unchecked route.
 */
export const ConnectPayload = Schema.Struct({
  target: ConnectTarget,
  /**
   * A signing preset (`PresetName`) the source must be signed with, for a
   * source this adds or one that already enforces it. Plain, so a name no
   * preset has is answered with the presets there are. "none" explicitly
   * preserves the current check or adds a source without one.
   */
  verify: Schema.String,
});
export type ConnectPayload = typeof ConnectPayload.Type;

/** Decode the flat form only to give earlier clients an actionable 400.
 * It is never a valid instruction to change routing. */
export const ConnectBody = Schema.Union([
  ConnectPayload,
  ConnectTarget.annotate({
    description:
      "Legacy clients only. Always refused with InvalidConnection. Use target and verify.",
  }),
]);
export type ConnectBody = typeof ConnectBody.Type;

/** A connection read: the request routing takes, its preset known. */
export type Connect = Omit<ConnectRequest, "verify" | "exclusive"> & {
  readonly verify?: PresetName;
};

const decodeSource = Schema.decodeUnknownOption(SourceName);
const decodeDestination = Schema.decodeUnknownOption(DestinationName);
const decodeUrl = Schema.decodeUnknownOption(DestinationUrl);
const decodePreset = Schema.decodeUnknownOption(PresetName);

const notAName = (field: "source" | "destination", given: string) =>
  new InvalidConnection({
    field,
    message: `${JSON.stringify(given)} is not a ${field} name. Use ${nameRule}.`,
  });

/**
 * Where a connection goes, read; or the first thing in it refused. Only
 * the target's own fields are taken, so provider setup never carries a
 * caller's `verify` on.
 */
export const readTarget = (
  payload: ConnectTarget,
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
  const taken = {
    source: source.value,
    destination: destination.value,
    ...(payload.via === undefined ? {} : { via: payload.via }),
  };
  if (payload.url === undefined) {
    return Result.succeed(taken);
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
  return Result.succeed({ ...taken, url: url.value });
};

/** The connection asked for, read; or the first thing in it refused. */
export const read = (
  payload: ConnectBody,
): Result.Result<
  Connect,
  InvalidConnection | InvalidDestination | InvalidVerify
> => {
  if (!("target" in payload)) {
    return Result.fail(
      new InvalidConnection({
        field: "source",
        message:
          "Choose how to verify this source in Get started on the dashboard. For CLI access, update dh to a version with dh connect --verify. API clients must send target and verify.",
      }),
    );
  }
  return Result.flatMap(readTarget(payload.target), (target) => {
    if (payload.verify === "none") {
      return Result.succeed(target);
    }
    const verify = decodePreset(payload.verify);
    return Option.isNone(verify)
      ? Result.fail(
          new InvalidVerify({
            source: target.source,
            message: `${JSON.stringify(payload.verify)} is not a signing preset. Use one of ${presetNames.join(", ")}.`,
          }),
        )
      : Result.succeed({ ...target, verify: verify.value });
  });
};
