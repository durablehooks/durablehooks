/**
 * What the Overview of a person's local environment shows while no machine
 * is listening to it (`domain/Local.ts` decides which, and writes every
 * word a command needs):
 *
 * - `SetupPanel`: no machine has ever connected. The steps, in order, each
 *   with its exact command and a button that copies it; the ones the
 *   dashboard can see are done say so. With sign-in off it first says
 *   that `dh listen` is needed only for destinations `via: "listen"`,
 *   since the local dispatcher already reaches localhost.
 * - `ReconnectPanel`: a machine was connected before and is not now. When
 *   it last was, and the one command that brings it back.
 *
 * Both end with a line a screen reader is told about when it changes,
 * which says the page is waiting for a machine: the panel itself goes
 * away when one connects, and the bar says it is online.
 *
 * They are view functions: what they show is the Overview's to read, and
 * the copy buttons keep their own state.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Card, CardContent, CardHeader, CardTitle } from "#ui/card";
import { Code, CodeBlock } from "#ui/code";
import { Dot, Status } from "#ui/status";
import { Step, StepBody, Steps, StepTitle } from "#ui/steps";
import type * as Local from "../domain/Local.ts";
import { CopyButton } from "./CopyButton.ts";

/**
 * Text to copy as it is: a command, or a file with its name above it. The
 * button copies exactly what is shown.
 */
const Copyable = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly text: string;
    readonly label: string;
    readonly name?: string | undefined;
  },
) =>
  h.div
    .attr("data-slot", options.name === undefined ? "command" : "file")
    .class(cn("mt-2 overflow-hidden rounded-md border bg-muted"))
    .children(
      options.name !== undefined &&
        h.div
          .class(
            cn("border-b px-3 py-1.5 font-mono text-2xs text-muted-foreground"),
          )
          .children(options.name),
      h.div.class(cn("flex items-start gap-2 pr-2")).children(
        CodeBlock(h, { class: cn("min-w-0 flex-1 px-3 py-2") }).children(
          options.text,
        ),
        h.span.class(cn("pt-2")).children(
          CopyButton(h, {
            key: options.key,
            props: { text: options.text, label: options.label },
          }),
        ),
      ),
    );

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
        CardTitle(h).children(
          options.signIn ? "Connect your machine" : "Send through dh listen",
        ),
      ),
      CardContent(h).children(
        h.p
          .class(cn("mb-5 max-w-2xl text-muted-foreground"))
          .children(
            options.signIn
              ? "This environment is yours, for developing on your own computer. Providers send to it here, and dh listen passes each webhook on to your app, wherever it runs. No machine has connected yet."
              : [
                  "This stack's dispatcher runs on your computer, so a destination on localhost needs nothing more. ",
                  Code(h).children("dh listen"),
                  " is only for destinations marked ",
                  Code(h).children('via: "listen"'),
                  ", which it then sends from your machine itself.",
                ],
          ),
        Steps(h, { label: "Connect your machine" }).children(
          options.steps.map((step, index) =>
            Step(h, { number: index + 1, done: step.done })
              .key(step.id)
              .attr("data-step", step.id)
              .children(
                StepBody(h).children(
                  StepTitle(h, { title: step.title, done: step.done }),
                  h.p
                    .class(cn("mt-0.5 text-muted-foreground"))
                    .children(
                      step.done && step.doneText !== null
                        ? step.doneText
                        : step.text,
                    ),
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
      Waiting(h, "Waiting for a machine. This page updates when one connects."),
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
      Waiting(h, "Waiting for it to connect. This page updates when it does."),
    );
