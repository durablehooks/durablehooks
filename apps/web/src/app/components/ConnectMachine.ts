/**
 * What the Overview of a person's local environment shows while the machine
 * that was connected to it before is not (`domain/Local.ts` decides when,
 * and writes the command): `ReconnectPanel`, which one, when it last was,
 * and the one command that brings it back. A machine never connected is
 * Get started's to connect (`pages/setup/`).
 *
 * It ends with a status line a screen reader is told about when it
 * changes, "Waiting for your machine": the panel itself goes away when one
 * connects, and the bar says it is online.
 *
 * A view function: what it shows is the Overview's to read, and the copy
 * button keeps its own state.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Card, CardContent, CardHeader, CardTitle } from "#ui/card";
import { Dot, Status } from "#ui/status";
import { Copyable } from "./Copyable.ts";

/** The line that says the page is waiting, read out when it changes. */
const Waiting = <M>(h: Html.H<M>, text: string) =>
  h.p
    .attrs({ role: "status", "aria-live": "polite", "data-slot": "waiting" })
    .class(
      cn(
        "flex items-center gap-2 border-t px-4 py-3 text-xs text-muted-foreground",
      ),
    )
    .children(Status(h).children(Dot(h, { tone: "none" }), text));

/** A machine that was connected before, and the command that brings it back. */
export const ReconnectPanel = <M>(
  h: Html.H<M>,
  options: {
    readonly text: string;
    readonly command: string;
    readonly class?: string | undefined;
  },
) =>
  Card(h, { class: cn("overflow-hidden", options.class) })
    .attr("data-slot", "reconnect-machine")
    .children(
      CardHeader(h).children(
        CardTitle(h).children("Your machine is not connected"),
      ),
      CardContent(h).children(
        h.p.class(cn("text-muted-foreground")).children(options.text),
        Copyable(h, {
          key: "reconnect",
          text: options.command,
          label: `Copy the command: ${options.command}`,
        }),
      ),
      Waiting(h, "Waiting for your machine"),
    );
