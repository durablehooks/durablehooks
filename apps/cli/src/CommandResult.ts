/** Keep rejected action diagnostics separate from payloads and sensitive links. */
import { Schema } from "effect";
export class CommandProblem extends Schema.TaggedError<CommandProblem>()(
  "CommandProblem",
  { message: Schema.String },
) {}
export const problem = (message: string) => new CommandProblem({ message });
export const pretty = (value: unknown) => JSON.stringify(value, null, 2);
