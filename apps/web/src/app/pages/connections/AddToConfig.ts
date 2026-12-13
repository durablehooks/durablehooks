/**
 * "Add to config", for a destination marked **Not in config**
 * (`domain/NotInConfig.ts`): a dialog with the lines to add to the config
 * file's `destinations` and `connections` for what was added here, and the
 * command that applies it, each to copy (`domain/RoutingCommands.ts`).
 * Until the file has them, `dh apply` refuses it, since applying it would
 * take them away; the dashboard says what to write and never writes it.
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
import { Code } from "#ui/code";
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
    /** The destination whose row it is on, which its button names. */
    name: Schema.String,
    /** Destinations to add to `destinations`: none when the file has it. */
    destinations: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        url: Schema.String,
        events: Schema.optional(Schema.Array(Schema.String)),
        timeoutSeconds: Schema.optional(Schema.Number),
        retries: Schema.optional(Schema.Number),
        via: Schema.optional(Schema.Literal("listen")),
      }),
    ),
    sources: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({ name: Schema.String, verify: Schema.String }),
      ),
    ),
    /** Connections to add to `connections`. */
    connections: Schema.Array(
      Schema.Struct({ source: Schema.String, destination: Schema.String }),
    ),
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
    const { environmentId, name, destinations, connections, local } = h.props;
    const target = { signIn: !local, environmentId };
    return h.span.attr("data-slot", "add-to-config").children(
      // Drawn as the links beside it are: it opens a dialog, not a page.
      h.button
        .attrs({
          type: "button",
          "aria-label": `Add ${name} to the config file`,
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
            alertDialog.portal(h.div)?.children(
              AlertDialogBackdrop(h, alertDialog, {
                class: cn("data-[ending-style]:transition-none"),
              }),
              AlertDialogViewport(h, alertDialog).children(
                // Its text from the start: the button is in a cell aligned
                // to the end, and the dialog inherits it.
                AlertDialogPopup(h, alertDialog, {
                  class: cn(
                    "max-w-xl text-start data-[ending-style]:transition-none",
                  ),
                })
                  .attr("data-slot", "add-to-config-dialog")
                  .children(
                    AlertDialogHeader(h).children(
                      AlertDialogTitle(h, alertDialog).children(
                        "Add to config",
                      ),
                      AlertDialogDescription(h, alertDialog).children(
                        "Add to ",
                        Code(h).children("durablehooks.config.ts"),
                        local
                          ? ", then apply."
                          : ", then apply with an API key.",
                      ),
                    ),
                    h.div.children(
                      h.props.sources &&
                        h.props.sources.length > 0 &&
                        Copyable(h, {
                          key: "sources",
                          name: "sources",
                          label: "Copy the lines to add to sources",
                          text: h.props.sources
                            .map(
                              (s) =>
                                `    ${JSON.stringify(s.name)}: { verify: ${JSON.stringify(s.verify)} },`,
                            )
                            .join("\n"),
                        }),
                      destinations.length > 0 &&
                        Copyable(h, {
                          key: "destinations",
                          name: "destinations",
                          text: destinations
                            .map((each) =>
                              RoutingCommands.destinationLine(each.name, each),
                            )
                            .join("\n"),
                          label: "Copy the lines to add to destinations",
                          class: cn("mt-0"),
                        }),
                      connections.length > 0 &&
                        Copyable(h, {
                          key: "connections",
                          name: "connections",
                          text: connections
                            .map(RoutingCommands.connectionLine)
                            .join("\n"),
                          label: "Copy the lines to add to connections",
                          class: cn(destinations.length === 0 && "mt-0"),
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
