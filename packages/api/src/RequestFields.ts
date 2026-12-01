/**
 * The `fields` a list of requests is asked to read from each body
 * (`FieldPath.ts` in the delivery context), as the API takes them: one
 * query parameter, the paths separated by commas, since no path holds one
 * (`?fields=data.object.amount,type`).
 *
 * The endpoint takes the parameter as a plain string and the API Worker
 * reads it with `read`, after access, so a path it refuses is answered 400
 * with `InvalidField`, which names the path and says what a path may be:
 * a Schema refusing it would answer an empty 400. `dh` reads its `--field`
 * flags the same way before it asks.
 */
import {
  type FieldPaths,
  FieldPath,
  maxFields,
  split,
} from "@durablehooks/delivery/domain/FieldPath";
import { Result, Schema } from "effect";

/** A path the list cannot read, or more of them than it reads. */
export class InvalidField extends Schema.TaggedError<InvalidField>()(
  "InvalidField",
  {
    /** The path refused, as it was given; empty when there were too many. */
    field: Schema.String,
    message: Schema.String,
  },
) {}

const matches = Schema.is(FieldPath);
/** Whether a path may be read: a plain answer, not a narrowing. */
const isPath = (text: string): boolean => matches(text);

/**
 * The paths in `text`, each once, in the order given: `undefined` for none,
 * or the first refused.
 */
export const read = (
  text: string | undefined,
): Result.Result<FieldPaths | undefined, InvalidField> => {
  const paths = [...new Set(split(text ?? ""))];
  if (paths.length === 0) {
    return Result.succeed(undefined);
  }
  const refused = paths.find((path) => !isPath(path));
  if (refused !== undefined) {
    return Result.fail(
      new InvalidField({
        field: refused,
        message: `"${refused}" is not a path a list can read: use dotted keys of letters, digits, _ and -, with [n] for an index, such as data.object.amount, at most 100 characters`,
      }),
    );
  }
  if (paths.length > maxFields) {
    return Result.fail(
      new InvalidField({
        field: "",
        message: `A list reads at most ${maxFields} fields; ${paths.length} were asked for`,
      }),
    );
  }
  return Result.succeed(paths);
};
