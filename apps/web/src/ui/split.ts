/**
 * A list, and beside it the detail of one of its rows: a row opens in a
 * panel, so a person reads one thing and stays where they were in the list
 * (which row is open is the screen's, in its address; moving between rows
 * is `#lib/selection`).
 *
 * From `lg` up the panel sits at the end of the list's screen, stays under
 * the shell's bar (`#ui/sidebar`, `h-13`) as the list scrolls, and scrolls
 * on its own. Below `lg` there is no room for
 * both: the panel takes the content's whole width and the list is hidden
 * until it is closed, so the panel always has a way to close.
 *
 * The keys that move through the list are named behind a button in its
 * filter bar (`SplitKeys`), not under it.
 *
 * It knows nothing of what is listed. The dashboard and the control plane
 * are both drawn with it.
 */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Tooltip } from "@effect/ui-kit";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { Kbd } from "#ui/code";
import * as Icons from "#ui/icons";
import { TooltipPopup, TooltipPositioner, tooltipProps } from "#ui/tooltip";

const SplitKeysMessage = UiSchema.TaggedEnum({
  RequestedOpenTip: {},
  RequestedCloseTip: {},
  PressedTrigger: {},
});

interface ClassOption {
  readonly class?: string | undefined;
}

/** Around the list's side and the panel. */
export const Split = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly open: boolean },
) => h.div.class(cn(options.open && "lg:flex lg:items-start", options.class));

/** The list's side: the screen as it is with nothing open. */
export const SplitList = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly open: boolean },
) =>
  h.div.class(
    cn("min-w-0 flex-1", options.open && "max-lg:hidden", options.class),
  );

/** The panel, a landmark named for what it shows. */
export const SplitPanel = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label: string },
) =>
  h.aside
    .attrs({ "aria-label": options.label, "data-slot": "panel" })
    .class(
      cn(
        "min-w-0 bg-background",
        "lg:sticky lg:top-13 lg:h-[calc(100vh-3.25rem)] lg:w-120 lg:shrink-0 lg:overflow-y-auto lg:border-l",
        options.class,
      ),
    );

/**
 * The panel's top line: what it shows (an identifier), and at its end the
 * ways out: to the thing's own page, and closing it.
 */
export const SplitPanelBar = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn(
      "flex min-h-11 items-center gap-1 border-b px-5 max-md:px-4",
      options.class,
    ),
  );

/** What is in the panel under its bar. */
export const SplitPanelBody = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption = {},
) => h.div.class(cn("px-5 pt-4 pb-8 max-md:px-4", options.class));

/**
 * The keys that move through a list that opens its rows, behind a small
 * keyboard button in the list's filter bar (`FilterActions`): J and K, Enter
 * and Esc, which work only with focus in the list or the panel (a screen
 * listens for them only then, so a letter is never a shortcut elsewhere).
 * Only where a window is wide enough to have a keyboard worth naming.
 *
 * It keeps whether its tooltip is open to itself, so a screen drops it in.
 */
export const SplitKeys = Html.component({
  name: "SplitKeys",
  model: Schema.Struct({ open: Schema.Boolean }),
  message: SplitKeysMessage,
  restore: false,
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpenTip: ($) => $.evolve({ open: true }),
    RequestedCloseTip: ($) => $.evolve({ open: false }),
    PressedTrigger: ($) => $.evolve({ open: true }),
  },
  view: (h, model) => {
    const row = (keys: ReadonlyArray<string>, what: string) =>
      h.li
        .class(cn("flex items-center justify-between gap-4"))
        .children(
          h.span
            .class(cn("flex gap-1"))
            .children(keys.map((key) => Kbd(h).children(key))),
          h.span.class(cn("text-muted-foreground")).children(what),
        );
    return Tooltip(h, {
      props: tooltipProps(model.open),
      onEmit: {
        RequestedOpen: () => SplitKeysMessage.RequestedOpenTip(),
        RequestedClose: () => SplitKeysMessage.RequestedCloseTip(),
      },
      view: (tooltip) =>
        h.span
          .attr("data-slot", "keys")
          .class(cn("inline-flex max-md:hidden"))
          .children(
            tooltip
              .trigger(
                h.button
                  .attrs({ type: "button", "aria-label": "Keyboard shortcuts" })
                  .class(
                    buttonVariants({
                      variant: "ghost",
                      size: "icon-sm",
                      class: cn(
                        "text-muted-foreground data-[popup-open]:bg-accent",
                      ),
                    }),
                  ),
              )
              .on("click", SplitKeysMessage.PressedTrigger())
              .children(Icons.Keyboard(h, 15)),
            TooltipPositioner(h, tooltip).children(
              TooltipPopup(h, tooltip, { class: cn("w-56") }).children(
                h.p
                  .class(cn("mb-1.5 font-medium"))
                  .children("In the list or the panel"),
                h.ul
                  .class(cn("flex flex-col gap-1"))
                  .children(
                    row(["J", "K"], "Next, previous"),
                    row(["Enter"], "Open"),
                    row(["Esc"], "Close"),
                  ),
              ),
            ),
          ),
    });
  },
});
