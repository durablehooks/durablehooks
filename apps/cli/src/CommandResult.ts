/** Keep rejected action diagnostics separate from payloads and sensitive links. */
import { Effect, Schema } from "effect";
export class CommandProblem extends Schema.TaggedError<CommandProblem>()(
  "CommandProblem",
  { message: Schema.String },
) {}
export const problem = (message: string) => new CommandProblem({ message });
export const pretty = (value: unknown) => JSON.stringify(value, null, 2);
export const refused = <A, E extends { _tag: string }, R>(
  call: Effect.Effect<A, E, R>,
) =>
  call.pipe(
    Effect.mapError(
      (e) =>
        new CommandProblem({
          message:
            "Request refused (" +
            e._tag +
            "). Check your inputs, workspace and permissions.",
        }),
    ),
  );
