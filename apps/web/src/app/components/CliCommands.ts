/**
 * A screen's one way to the terminal: a quiet `CLI` line that opens the
 * commands doing from `dh` what the screen's buttons do, each to copy.
 * A screen has at most one, folded, so a command is never printed under
 * every action it mirrors; where the dashboard does the job, a person
 * never needs to open it.
 *
 * `data-slot=cli` names it for a test; each command inside is a
 * `Copyable`, `data-slot=command`.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Disclosure, DisclosureSummary } from "#ui/disclosure";
import { Copyable } from "./Copyable.ts";

export interface CliCommand {
  /** Its copy button's key, unique among the screen's commands. */
  readonly key: string;
  readonly text: string;
  /** What is copied, for a screen reader. */
  readonly label: string;
}

export const CliCommands = <M>(
  h: Html.H<M>,
  options: {
    readonly commands: ReadonlyArray<CliCommand>;
    readonly class?: string | undefined;
  },
) =>
  options.commands.length > 0 &&
  Disclosure(h, { class: cn(options.class) })
    .attr("data-slot", "cli")
    .children(
      DisclosureSummary(h).children("CLI"),
      options.commands.map((command) =>
        Copyable(h, {
          key: command.key,
          text: command.text,
          label: command.label,
        }),
      ),
    );
