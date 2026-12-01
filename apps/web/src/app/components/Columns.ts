/**
 * "Columns", at the end of the Requests screen's filter bar: the paths into
 * each webhook's JSON body that the list shows as columns of their own
 * (`data.object.amount`). A button opens a popover with the columns chosen,
 * each with a × that removes it, and a small form that adds one, read when
 * it is sent, as every form here is.
 *
 * It keeps to itself whether it is open and why the last path typed was
 * refused, and tells its screen only the columns chosen now (`Chose`),
 * which the screen puts in the address (`domain/Columns.ts`).
 */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Popover } from "@effect/ui-kit";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { Button, buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { inputVariants } from "#ui/input";
import { Hint } from "#ui/label";
import { PopoverPopup, PopoverPositioner, PopoverTitle } from "#ui/popover";
import * as Columns from "../domain/Columns.ts";

export const ColumnsEvents = UiSchema.TaggedEnum({
  /** The columns, as they are to be now: one added or one removed. */
  Chose: { columns: Schema.Array(Schema.String) },
});

export const ColumnsMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  SubmittedPath: { path: Schema.String },
  PressedRemove: { path: Schema.String },
});

export const ColumnsControl = Html.component({
  name: "Columns",
  props: Schema.Struct({
    /** The paths shown now, as the address names them. */
    chosen: Schema.Array(Schema.String),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    /** Why the path last sent was refused, until another is sent. */
    refused: Schema.NullOr(Schema.String),
  }),
  message: ColumnsMessage,
  events: ColumnsEvents,
  // An open popover is not worth restoring with the page.
  restore: false,
}).make({
  init: () => ({ open: false, refused: null }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true, refused: null }),
    RequestedClose: ($) => $.evolve({ open: false, refused: null }),
    SubmittedPath: ($, { path }) => {
      const typed = path.trim();
      const refused = Columns.refusal(typed, $.props.chosen);
      return refused === null
        ? $.evolve({ refused: null }).emit(
            ColumnsEvents.Chose({ columns: [...$.props.chosen, typed] }),
          )
        : $.evolve({ refused });
    },
    PressedRemove: ($, { path }) =>
      $.evolve({ refused: null }).emit(
        ColumnsEvents.Chose({
          columns: $.props.chosen.filter((chosen) => chosen !== path),
        }),
      ),
  },
  view: (h, model) => {
    const { chosen } = h.props;
    const full = chosen.length >= Columns.max;
    return Popover(h, {
      props: {
        open: model.open,
        side: "bottom",
        align: "end",
        sideOffset: 4,
      },
      onEmit: {
        RequestedOpen: () => ColumnsMessage.RequestedOpen(),
        RequestedClose: () => ColumnsMessage.RequestedClose(),
        Settled: () => undefined,
      },
      view: (popover) =>
        h.div.attr("data-slot", "columns").children(
          popover
            .trigger({
              element: h.button.class(
                buttonVariants({ variant: "outline", size: "sm" }),
              ),
            })
            .children(
              "Columns",
              chosen.length > 0 && [
                // A space of its own, so it is read "Columns 2".
                " ",
                h.span
                  .class(cn("font-normal text-muted-foreground"))
                  .children(String(chosen.length)),
              ],
            ),
          popover.portal(h.dialog)?.children(
            PopoverPositioner(h, popover).children(
              PopoverPopup(h, popover).children(
                PopoverTitle(h, popover).children("Columns from the body"),
                Hint(h, { class: cn("mb-2.5") }).children(
                  `A path into each JSON body, shown beside its request. Up to ${Columns.max}.`,
                ),
                chosen.length > 0 &&
                  h.ul
                    .attr("aria-label", "Columns shown")
                    .class(cn("mb-2.5 flex flex-col gap-1"))
                    .children(
                      chosen.map((path) =>
                        h.li
                          .key(path)
                          .class(
                            cn(
                              "flex h-7 items-center gap-2 rounded-sm bg-muted pr-0.5 pl-2",
                            ),
                          )
                          .children(
                            h.code
                              .class(
                                cn("min-w-0 flex-1 truncate font-mono text-xs"),
                              )
                              .attr("title", path)
                              .children(path),
                            h.button
                              .attrs({
                                type: "button",
                                "aria-label": `Remove the ${path} column`,
                              })
                              .class(
                                cn(
                                  "inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground",
                                  "transition-colors duration-150 hover:bg-accent hover:text-foreground",
                                ),
                              )
                              .on(
                                "click",
                                ColumnsMessage.PressedRemove({ path }),
                              )
                              .children(Icons.X(h, 12)),
                          ),
                      ),
                    ),
                full
                  ? Hint(h).children(
                      `${Columns.max} columns shown: remove one to add another.`,
                    )
                  : h.form
                      // A new form once a column is added, so the path
                      // typed is gone.
                      .key(`add:${chosen.join(",")}`)
                      .attrs({ "aria-label": "Add a column", novalidate: "" })
                      .class(cn("flex gap-2"))
                      .on("submit", ({ entries }) =>
                        ColumnsMessage.SubmittedPath({
                          path:
                            entries.find(([name]) => name === "path")?.[1] ??
                            "",
                        }),
                      )
                      .children(
                        // Opened to add a column: the field has the
                        // keyboard, not the first column's ×.
                        popover
                          .initialFocus(
                            h.input.class(
                              inputVariants({
                                size: "sm",
                                class: cn("flex-1 font-mono"),
                              }),
                            ),
                          )
                          .attrs({
                            name: "path",
                            type: "text",
                            placeholder: "data.object.amount",
                            "aria-label": "Path into the body",
                            "aria-invalid":
                              model.refused === null ? undefined : "true",
                            autocomplete: "off",
                            spellcheck: "false",
                            maxlength: "100",
                          }),
                        Button(h, {
                          variant: "outline",
                          size: "sm",
                          props: { type: "submit" },
                        }).children(Icons.Plus(h, 12), "Add"),
                      ),
                model.refused !== null &&
                  Hint(h, { tone: "destructive", class: cn("mt-1.5") })
                    .attr("role", "alert")
                    .children(model.refused),
              ),
            ),
          ),
        ),
    });
  },
});
