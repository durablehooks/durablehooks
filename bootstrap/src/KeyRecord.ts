/**
 * A kept key (`KeptKey`) out of its record in the bootstrap's state, as
 * `alchemy state read <stack>/<stage>/<resource>` prints it: the record as
 * JSON, with each redacted value written in clear under Alchemy's marker
 * (`{ "__redacted__": "<value>" }`, `alchemy/State`'s `encodeState`).
 *
 * Pure, so the offline copy's one piece of parsing is tested against a
 * record made with Alchemy's own encoding. It answers the key or why there
 * is none, and a reason never quotes what it read.
 */
import * as SecretsKeyValue from "@durablehooks/secrets-store/SecretsKeyValue";
import { REDACTED_MARKER } from "alchemy/State";
import { Option, Result, Schema } from "effect";

const Record = Schema.Struct({
  attr: Schema.Struct({
    key: Schema.Struct({ [REDACTED_MARKER]: Schema.String }),
  }),
});

const decodeRecord = Schema.decodeUnknownResult(Schema.fromJsonString(Record));

/**
 * The key in a printed record. What the command printed around the JSON
 * (a line of its own before it) is passed over: the record is from its
 * first `{` to its last `}`.
 */
export const keyFromRecord = (
  printed: string,
): Result.Result<string, string> => {
  const start = printed.indexOf("{");
  const end = printed.lastIndexOf("}");
  if (start === -1 || end < start) {
    return Result.fail("no record was printed");
  }
  const record = decodeRecord(printed.slice(start, end + 1));
  if (Result.isFailure(record)) {
    return Result.fail("the record holds no kept key");
  }
  const key = record.success.attr.key[REDACTED_MARKER];
  return Option.isSome(SecretsKeyValue.decode(key))
    ? Result.succeed(key.toLowerCase())
    : Result.fail("the record's key is not 32 bytes in hexadecimal");
};
