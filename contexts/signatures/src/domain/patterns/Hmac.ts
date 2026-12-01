/**
 * The HMAC pattern: one HMAC for every provider that signs with one,
 * described entirely by its settings and never by a provider's name.
 *
 * The settings say:
 *
 * - the algorithm (`sha1`, `sha256`, `sha512`) and how a signature is
 *   written (`hex`, `base64`);
 * - where the signature is: a header, alone (`x-shopify-hmac-sha256`),
 *   after a prefix (`sha256=`, `v1,`), or one field of a `k=v,k=v` list
 *   (Stripe's `v1`); and whether several may be given, which a field does
 *   by repeating (Stripe's `v1=...,v1=...`) and a plain header by entries
 *   separated by spaces (Standard Webhooks' `v1,... v1,...`), where an
 *   entry without the prefix is another version's and passed over;
 * - what is signed, as a list of parts: the timestamp and the id exactly
 *   as they were sent, the body's bytes, and literal text between them;
 * - where the timestamp (unix seconds) and the id are read from, a header
 *   or one field of one, and how far the timestamp may be from the
 *   arrival, either way;
 * - how the secret becomes key bytes: its text as UTF-8 (Stripe, GitHub,
 *   Shopify), or the base64 after an optional `whsec_` (Standard Webhooks,
 *   Svix).
 *
 * A header's name is written in lower case, as headers arrive.
 */
import {
  type Array as Arr,
  DateTime,
  Effect,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";
import { Mac } from "effect/crypto";
import { Base64, Hex } from "effect/encoding";
import * as Check from "../Check.ts";
import type { Key } from "../Key.ts";
import type { KeyLabel } from "../KeyLabel.ts";
import { CannotSign, InvalidSecret, type Pattern } from "../Pattern.ts";
import { HeaderName, type Headers, headerOf } from "../SignedRequest.ts";
import * as SigningSecret from "../SigningSecret.ts";
import * as SharedSecret from "./SharedSecret.ts";

/** The name of a field in a `k=v,k=v` header, such as `t` or `v1`. */
export const FieldName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]+$/, {
    expected: "a field name, such as v1",
  }),
);

export const Algorithm = Schema.Literals(["sha1", "sha256", "sha512"]);
export type Algorithm = typeof Algorithm.Type;

export const Encoding = Schema.Literals(["hex", "base64"]);
export type Encoding = typeof Encoding.Type;

/** Where the signature is. */
export const SignatureAt = Schema.Struct({
  header: HeaderName,
  /** Text each signature starts with, such as `sha256=` or `v1,`. */
  prefix: Schema.optionalKey(Schema.NonEmptyString),
  /** The field of a `k=v,k=v` header that holds it, such as `v1`. */
  field: Schema.optionalKey(FieldName),
  /**
   * Whether several may be given: the field repeated, or entries
   * separated by spaces. Absent: one.
   */
  several: Schema.optionalKey(Schema.Boolean),
});
export type SignatureAt = typeof SignatureAt.Type;

/** Where a value the signature covers is read: a header, or a field of one. */
export const ValueAt = Schema.Struct({
  header: HeaderName,
  field: Schema.optionalKey(FieldName),
});
export type ValueAt = typeof ValueAt.Type;

const toleranceExpected = "a whole number of seconds, at least 1";

/** How far a timestamp may be from the arrival, either way. */
export const ToleranceSeconds = Schema.Number.check(
  Schema.isInt({ expected: toleranceExpected }),
  Schema.isGreaterThanOrEqualTo(1, { expected: toleranceExpected }),
);

export const TimestampAt = Schema.Struct({
  ...ValueAt.fields,
  toleranceSeconds: ToleranceSeconds,
});
export type TimestampAt = typeof TimestampAt.Type;

/** One part of what is signed. */
export const Part = Schema.Union([
  Schema.Literals(["timestamp", "id", "body"]),
  Schema.Struct({ literal: Schema.String }),
]);
export type Part = typeof Part.Type;

/** How the secret becomes key bytes. */
export const KeyFrom = Schema.Literals(["text", "base64"]);
export type KeyFrom = typeof KeyFrom.Type;

/** The settings' fields, for a config file's `{ as: "hmac", ... }` too. */
export const fields = {
  algorithm: Algorithm,
  encoding: Encoding,
  signature: SignatureAt,
  timestamp: Schema.optionalKey(TimestampAt),
  id: Schema.optionalKey(ValueAt),
  signed: Schema.Array(Part),
  /** Absent: `text`. */
  key: Schema.optionalKey(KeyFrom),
};

interface Shape {
  readonly signature: SignatureAt;
  readonly timestamp?: TimestampAt;
  readonly id?: ValueAt;
  readonly signed: ReadonlyArray<Part>;
}

/**
 * What makes settings mean something: the body is signed, the timestamp
 * and the id are signed exactly when they are read, and a header that
 * holds more than one of the values is read by its fields, a field each.
 */
export const consistent = Schema.makeFilter((settings: Shape) => {
  const signs = (part: "timestamp" | "id" | "body") =>
    settings.signed.includes(part);
  if (!signs("body")) {
    return {
      path: ["signed"],
      issue: 'what is signed must include "body"',
    };
  }
  for (const part of ["timestamp", "id"] as const) {
    const read = settings[part] !== undefined;
    if (signs(part) && !read) {
      return `"${part}" is signed, so where it is read from must be given as ${part}`;
    }
    if (read && !signs(part)) {
      return {
        path: ["signed"],
        issue: `${part} is read, so it must be signed: one that is not proves nothing`,
      };
    }
  }
  const uses = [settings.signature, settings.timestamp, settings.id].filter(
    (at) => at !== undefined,
  );
  for (const use of uses) {
    const shared = uses.filter((other) => other.header === use.header);
    if (
      shared.length > 1 &&
      shared.some((other) => other.field === undefined)
    ) {
      return `${use.header} is read for more than one value, so each must be read from a field of it`;
    }
    // `sign` would write the field twice, and `verify` refuses that.
    if (shared.filter((other) => other.field === use.field).length > 1) {
      return `${use.header}'s field ${use.field} is read for more than one value, so each must be read from a field of its own`;
    }
  }
  return true;
});

export const Settings = Schema.Struct(fields).check(consistent);
export type Settings = typeof Settings.Type;

const algorithms: Record<Algorithm, Mac.Algorithm> = {
  sha1: Mac.hmacSha1,
  sha256: Mac.hmacSha256,
  sha512: Mac.hmacSha512,
};

const encoder = new TextEncoder();

/** The `k=v` pairs of a header, in order; items without `=` passed over. */
const pairsOf = (value: string): ReadonlyArray<readonly [string, string]> =>
  value.split(",").flatMap((item) => {
    const equals = item.indexOf("=");
    return equals <= 0
      ? []
      : [
          [
            item.slice(0, equals).trim(),
            item.slice(equals + 1).trim(),
          ] as const,
        ];
  });

/** A value the signature covers, read, or why it could not be. */
const readValue = (
  value: string,
  at: ValueAt,
): Result.Result<string, string> => {
  if (at.field === undefined) {
    const trimmed = value.trim();
    return trimmed === ""
      ? Result.fail("it is empty")
      : Result.succeed(trimmed);
  }
  const found = pairsOf(value).filter(([name]) => name === at.field);
  const [first] = found;
  if (first === undefined || first[1] === "") {
    return Result.fail(`it has no ${at.field} field`);
  }
  if (found.length > 1) {
    return Result.fail(`it has more than one ${at.field} field`);
  }
  return Result.succeed(first[1]);
};

const decode = (encoding: Encoding, text: string) =>
  encoding === "hex" ? Hex.decode(text) : Base64.decode(text);

const encode = (encoding: Encoding, bytes: Uint8Array) =>
  encoding === "hex" ? Hex.encode(bytes) : Base64.encode(bytes);

/**
 * The most signatures one header may carry. A provider sends one, or one
 * per secret while a secret is rolled.
 */
export const maxSignatures = 8;

/** The signatures a header carries, decoded, or why it could not be read. */
const readSignatures = (
  value: string,
  at: SignatureAt,
  encoding: Encoding,
): Result.Result<ReadonlyArray<Uint8Array>, string> => {
  const several = at.several === true;
  let candidates: ReadonlyArray<string>;
  if (at.field !== undefined) {
    const field = at.field;
    candidates = pairsOf(value)
      .filter(([name]) => name === field)
      .map(([, signature]) => signature);
    if (candidates.length === 0) {
      return Result.fail(`it has no ${field} field`);
    }
    if (!several && candidates.length > 1) {
      return Result.fail(`it has more than one ${field} field`);
    }
  } else {
    candidates = several
      ? value.split(" ").filter((entry) => entry !== "")
      : [value.trim()];
  }
  const prefix = at.prefix;
  if (prefix !== undefined) {
    if (several) {
      candidates = candidates
        .filter((entry) => entry.startsWith(prefix))
        .map((entry) => entry.slice(prefix.length));
      if (candidates.length === 0) {
        return Result.fail(`it has no signature starting ${prefix}`);
      }
    } else {
      const [only = ""] = candidates;
      if (!only.startsWith(prefix)) {
        return Result.fail(`it does not start with ${prefix}`);
      }
      candidates = [only.slice(prefix.length)];
    }
  }
  // The header is the sender's to write: more than a rolled secret could
  // ever need is refused before anything is compared.
  if (candidates.length > maxSignatures) {
    return Result.fail(`it has more than ${maxSignatures} signatures`);
  }
  const decoded: Array<Uint8Array> = [];
  for (const candidate of candidates) {
    const bytes = decode(encoding, candidate);
    if (Result.isFailure(bytes) || bytes.success.length === 0) {
      return Result.fail(
        `a signature is not ${encoding === "hex" ? "hexadecimal" : "base64"}`,
      );
    }
    decoded.push(bytes.success);
  }
  return Result.succeed(decoded);
};

/** Unix seconds, as a timestamp is sent: digits, at most twelve. */
const secondsPattern = /^\d{1,12}$/;

/** The bytes the signature covers, from the values as they were sent. */
const signedBytes = (
  settings: Settings,
  values: { readonly timestamp?: string; readonly id?: string },
  body: Uint8Array,
): Uint8Array => {
  const chunks = settings.signed.map((part) => {
    if (typeof part !== "string") {
      return encoder.encode(part.literal);
    }
    switch (part) {
      case "body":
        return body;
      case "timestamp":
        return encoder.encode(values.timestamp ?? "");
      case "id":
        return encoder.encode(values.id ?? "");
    }
  });
  const joined = new Uint8Array(
    chunks.reduce((length, chunk) => length + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
};

const key = (
  settings: Settings,
  secret: SigningSecret.SigningSecret,
  standing: KeyLabel["standing"],
): Result.Result<Key, InvalidSecret> => {
  if (settings.key !== "base64") {
    return SharedSecret.textKey(secret, standing);
  }
  const text = Redacted.value(secret);
  const encoded = text.startsWith(SigningSecret.prefix)
    ? text.slice(SigningSecret.prefix.length)
    : text;
  const bytes = Base64.decode(encoded);
  if (Result.isFailure(bytes) || bytes.success.length === 0) {
    return Result.fail(
      new InvalidSecret({
        message: `The secret is not base64 after ${SigningSecret.prefix}.`,
      }),
    );
  }
  return Result.succeed(SharedSecret.labelled(secret, standing, bytes.success));
};

/** The headers a value is read from, each once, in the order read. */
const headersRead = (settings: Settings): ReadonlyArray<string> => [
  ...new Set(
    [settings.signature, settings.timestamp, settings.id].flatMap((at) =>
      at === undefined ? [] : [at.header],
    ),
  ),
];

const verify = Effect.fn("Hmac.verify")(function* (
  settings: Settings,
  request: { readonly headers: Headers; readonly body: Uint8Array },
  keys: Arr.NonEmptyReadonlyArray<Key>,
  at: DateTime.Utc,
) {
  const steps: Array<Check.Step> = [];
  const values = new Map<string, string>();
  for (const header of headersRead(settings)) {
    const value = headerOf(request.headers, header);
    if (value === undefined) {
      return Check.missing(steps, header);
    }
    values.set(header, value);
    steps.push(new Check.HeaderFound({ header, passed: true }));
  }
  const valueOf = (header: string) => values.get(header) ?? "";

  const signature = settings.signature;
  const signatures = readSignatures(
    valueOf(signature.header),
    signature,
    settings.encoding,
  );
  if (Result.isFailure(signatures)) {
    return Check.malformed(
      steps,
      signature.header,
      "signature",
      signatures.failure,
    );
  }
  steps.push(
    new Check.HeaderRead({
      header: signature.header,
      reading: "signature",
      passed: true,
      count: signatures.success.length,
    }),
  );

  const read: { timestamp?: string; id?: string } = {};
  for (const part of ["timestamp", "id"] as const) {
    const where = settings[part];
    if (where === undefined) {
      continue;
    }
    const value = readValue(valueOf(where.header), where);
    if (Result.isFailure(value)) {
      return Check.malformed(steps, where.header, part, value.failure);
    }
    if (part === "timestamp" && !secondsPattern.test(value.success)) {
      return Check.malformed(
        steps,
        where.header,
        part,
        "the timestamp is not a whole number of seconds",
      );
    }
    read[part] = value.success;
    steps.push(
      new Check.HeaderRead({
        header: where.header,
        reading: part,
        passed: true,
      }),
    );
  }

  if (settings.timestamp !== undefined && read.timestamp !== undefined) {
    const checked = Check.timestamp({
      header: settings.timestamp.header,
      signedSeconds: Number(read.timestamp),
      at,
      toleranceSeconds: settings.timestamp.toleranceSeconds,
    });
    steps.push(checked.step);
    if (checked.outside !== undefined) {
      return Check.failed(steps, checked.outside);
    }
  }

  const mac = yield* Mac.Mac;
  const data = signedBytes(settings, read, request.body);
  const algorithm = algorithms[settings.algorithm];
  // One HMAC of what is signed per key, compared with every signature
  // given in constant time: the header is the sender's to write, so the
  // work never grows with how many signatures it carries.
  let match: KeyLabel | undefined;
  for (const candidate of keys) {
    const macKey = yield* SharedSecret.macKey(algorithm, candidate);
    const expected = yield* mac.sign(macKey, data).pipe(Effect.orDie);
    if (signatures.success.some((tag) => Mac.timingSafeEqual(expected, tag))) {
      match = candidate.label;
      break;
    }
  }
  return Check.matched(
    steps,
    "signature",
    keys.map((candidate) => candidate.label),
    match,
  );
});

/** A header's value as it is built: whole, or as `k=v` fields. */
interface Building {
  whole?: string;
  readonly fields: Array<readonly [string, string]>;
}

/** Every key where the header carries several signatures, else the first. */
const signsWith = (
  settings: Settings,
  keys: Arr.NonEmptyReadonlyArray<Key>,
): Arr.NonEmptyReadonlyArray<Key> =>
  settings.signature.several === true ? keys : [keys[0]];

const sign = Effect.fn("Hmac.sign")(function* (
  settings: Settings,
  request: { readonly headers: Headers; readonly body: Uint8Array },
  keys: Arr.NonEmptyReadonlyArray<Key>,
  at: DateTime.Utc,
) {
  const built = new Map<string, Building>();
  const put = (where: ValueAt, value: string) => {
    const building = built.get(where.header) ?? { fields: [] };
    if (where.field === undefined) {
      building.whole = value;
    } else {
      building.fields.push([where.field, value]);
    }
    built.set(where.header, building);
  };

  const values: { timestamp?: string; id?: string } = {};
  if (settings.timestamp !== undefined) {
    values.timestamp = String(Math.floor(DateTime.toEpochMillis(at) / 1000));
    put(settings.timestamp, values.timestamp);
  }
  if (settings.id !== undefined) {
    const id = settings.id;
    const sent = headerOf(request.headers, id.header);
    const value =
      sent === undefined
        ? Option.none()
        : Result.getSuccess(readValue(sent, id));
    if (Option.isNone(value)) {
      return yield* new CannotSign({
        message: `The request has no ${id.field === undefined ? id.header : `${id.field} in ${id.header}`}, which is signed.`,
      });
    }
    values.id = value.value;
    put(id, value.value);
  }

  const mac = yield* Mac.Mac;
  const data = signedBytes(settings, values, request.body);
  const algorithm = algorithms[settings.algorithm];
  const signatures: Array<string> = [];
  for (const each of signsWith(settings, keys)) {
    const macKey = yield* SharedSecret.macKey(algorithm, each);
    const tag = yield* mac.sign(macKey, data).pipe(Effect.orDie);
    signatures.push(
      `${settings.signature.prefix ?? ""}${encode(settings.encoding, tag)}`,
    );
  }
  if (settings.signature.field === undefined) {
    put(settings.signature, signatures.join(" "));
  } else {
    for (const signature of signatures) {
      put(settings.signature, signature);
    }
  }

  const headers: Record<string, string> = {};
  for (const [header, building] of built) {
    headers[header] =
      building.whole ??
      building.fields.map(([name, value]) => `${name}=${value}`).join(",");
  }
  return headers;
});

export const Hmac: Pattern<Settings> = {
  name: "hmac",
  Settings,
  key,
  verify,
  sign: Option.some(sign),
  signsWith,
  goesStale: (settings) => settings.timestamp !== undefined,
  toleranceSeconds: (settings) => settings.timestamp?.toleranceSeconds,
  requires: (settings) => (settings.id === undefined ? [] : [settings.id]),
  reads: (settings) => [
    ...new Set(
      [settings.signature, settings.timestamp, settings.id].flatMap((at) =>
        at === undefined ? [] : [at.header],
      ),
    ),
  ],
};
