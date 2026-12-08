/**
 * What the Overview of a person's local environment shows while no machine
 * is listening to it (`domain/Local.ts` decides which, and writes every
 * word a command needs):
 *
 * - `SetupPanel`: no machine has ever connected. The steps, in order, each
 *   a short title with its exact command and a button that copies it; the
 *   ones the dashboard can see are done are a title and a check. With
 *   sign-in off a tooltip on its title says that `dh listen` is needed
 *   only for destinations `via: "listen"`, since the local dispatcher
 *   already reaches localhost.
 * - `ReconnectPanel`: a machine was connected before and is not now. Which
 *   one, when it last was, and the one command that brings it back.
 *
 * Both end with a status line a screen reader is told about when it
 * changes, "Waiting for your machine": the panel itself goes away when one
 * connects, and the bar says it is online.
 *
 * They are view functions: what they show is the Overview's to read, and
 * the copy buttons keep their own state.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Card, CardContent, CardHeader, CardTitle } from "#ui/card";
import { Dot, Status } from "#ui/status";
import { Step, StepBody, Steps, StepTitle } from "#ui/steps";
import { InfoTip } from "#ui/tooltip";
import type * as Local from "../domain/Local.ts";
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

/** The steps that connect a machine to this environment. */
export const SetupPanel = <M>(
  h: Html.H<M>,
  options: {
    readonly steps: ReadonlyArray<Local.Step>;
    /** False on a stack with sign-in off. */
    readonly signIn: boolean;
    readonly class?: string | undefined;
  },
) =>
  Card(h, { class: cn("overflow-hidden", options.class) })
    .attr("data-slot", "connect-machine")
    .children(
      CardHeader(h).children(
        options.signIn
          ? CardTitle(h).children("Connect your machine")
          : h.div.class(cn("flex items-center gap-1.5")).children(
              CardTitle(h).children("Send through dh listen"),
              InfoTip(h, {
                key: "listen-only",
                props: {
                  text: 'Only for destinations marked via: "listen": this stack already reaches localhost',
                  label: "About dh listen",
                },
              }),
            ),
      ),
      CardContent(h).children(
        Steps(h, { label: "Connect your machine" }).children(
          options.steps.map((step, index) =>
            Step(h, { number: index + 1, done: step.done })
              .key(step.id)
              .attr("data-step", step.id)
              .children(
                StepBody(h).children(
                  StepTitle(h, { title: step.title, done: step.done }),
                  // A done step is its title and its check.
                  !step.done &&
                    step.text !== null &&
                    h.p
                      .class(cn("mt-0.5 text-muted-foreground"))
                      .children(step.text),
                  !step.done &&
                    step.file !== null &&
                    Copyable(h, {
                      key: `${step.id}-file`,
                      name: step.file.name,
                      text: step.file.text,
                      label: `Copy ${step.file.name}`,
                    }),
                  !step.done &&
                    Copyable(h, {
                      key: step.id,
                      text: step.command,
                      label: `Copy the command: ${step.command}`,
                    }),
                ),
              ),
          ),
        ),
      ),
      Waiting(h, "Waiting for your machine"),
    );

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
