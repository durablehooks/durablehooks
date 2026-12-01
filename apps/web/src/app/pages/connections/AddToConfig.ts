/**
 * "Add to config", for a source webhooks came from that routing does not
 * name: a dialog with the line to add to the config file's `connections`
 * and the command that applies it, each to copy
 * (`domain/RoutingCommands.ts`). Routing is the config file's, so the
 * dashboard says what to write and never writes it.
 *
 * Whether the dialog is open is what the person did, so it is the Model;
 * it is not worth keeping on Back.
 */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import {
  AlertDialogBackdrop,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogViewport,
} from "#ui/alert-dialog";
import { buttonVariants } from "#ui/button";
import { Copyable } from "../../components/Copyable.ts";
import * as RoutingCommands from "../../domain/RoutingCommands.ts";

export const AddToConfigMessage = UiSchema.TaggedEnum({
  ClickedAdd: {},
  ClosedAdd: {},
});

export const AddToConfig = Html.component({
  name: "AddToConfig",
  props: Schema.Struct({
    environmentId: Schema.String,
    source: Schema.String,
    /** The destinations routing has, by name: the line names one. */
    destinations: Schema.Array(Schema.String),
    /** Whether the stack runs with sign-in off: its command says `--local`. */
    local: Schema.Boolean,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: AddToConfigMessage,
  restore: false,
}).make({
  init: () => ({ open: false }),
  update: {
    ClickedAdd: ($) => $.evolve({ open: true }),
    ClosedAdd: ($) => $.evolve({ open: false }),
  },
  view: (h, model) => {
    const { environmentId, source, destinations, local } = h.props;
    const target = { signIn: !local, environmentId };
    return h.span.attr("data-slot", "add-to-config").children(
      // Drawn as the links beside it are: it opens a dialog, not a page.
      h.button
        .attrs({
          type: "button",
          "aria-label": `Add ${source} to the config file`,
        })
        .class(
          cn(
            "relative z-10 font-medium whitespace-nowrap text-foreground underline decoration-input underline-offset-3 transition-colors duration-150 hover:decoration-current",
          ),
        )
        .on("click", () => AddToConfigMessage.ClickedAdd())
        .children("Add to config"),
      AlertDialog(h, {
        props: { open: model.open },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => AddToConfigMessage.ClosedAdd(),
          Settled: () => undefined,
        },
        view: (alertDialog) =>
          h.div.children(
            alertDialog.portal(h.dialog)?.children(
              AlertDialogBackdrop(h, alertDialog, {
                class: cn("data-[ending-style]:transition-none"),
              }),
              AlertDialogViewport(h, alertDialog).children(
                AlertDialogPopup(h, alertDialog, {
                  class: cn("data-[ending-style]:transition-none"),
                })
                  .attr("data-slot", "add-to-config-dialog")
                  .children(
                    AlertDialogHeader(h).children(
                      AlertDialogTitle(h, alertDialog).children(
                        `Send ${source} somewhere`,
                      ),
                      AlertDialogDescription(h, alertDialog).children(
                        // With no destination yet, the line names one the
                        // file must define first, or applying it fails.
                        destinations.length === 0
                          ? "Routing has no destination yet: add one to destinations in the config file, with the address to deliver to, and name it in this line. "
                          : "",
                        local
                          ? "Add this to connections in the config file, then apply it:"
                          : "Add this to connections in the config file, then apply it with an API key for this environment:",
                      ),
                    ),
                    h.div.children(
                      Copyable(h, {
                        key: "line",
                        name: "durablehooks.config.ts",
                        text: RoutingCommands.connectSnippet(
                          source,
                          destinations,
                        ),
                        label: "Copy the line to add to the config file",
                        class: cn("mt-0"),
                      }),
                      Copyable(h, {
                        key: "apply",
                        text: RoutingCommands.apply(target),
                        label: "Copy the command that applies it",
                      }),
                    ),
                    AlertDialogFooter(h).children(
                      alertDialog
                        .initialFocus(
                          alertDialog.close(
                            h.button
                              .attr("type", "button")
                              .class(buttonVariants({ variant: "outline" })),
                          ),
                        )
                        .children("Close"),
                    ),
                  ),
              ),
            ),
          ),
      }),
    );
  },
});
