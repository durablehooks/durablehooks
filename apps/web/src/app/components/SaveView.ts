/**
 * "Save view", at the end of a list's filter bar (Requests, Deliveries):
 * a button that opens a popover with a name, read when it is sent, as
 * every form here is, and saves the list as it is narrowed now as a view
 * of the person's own (`SaveView`), which the sidebar then lists. It is
 * disabled while the list is at its defaults: there is nothing to save.
 *
 * It keeps to itself whether it is open, why the last save did not go,
 * and the name just saved, said once to a screen reader. The list's
 * search is its screen's to give (`domain/SavedViews.ts`, `searchOf`).
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  SavedViewScreen,
  SavedViewSearch,
} from "@durablehooks/tenancy/domain/SavedView";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Popover } from "@effect/ui-kit";
import { Effect, Layer, Result, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button, buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { inputVariants } from "#ui/input";
import { Hint } from "#ui/label";
import { PopoverPopup, PopoverPositioner, PopoverTitle } from "#ui/popover";
import { field } from "../domain/Form.ts";
import * as SavedViews from "../domain/SavedViews.ts";
import { SavedViewsTag } from "../queries/tags.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";

export const SaveViewMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  SubmittedName: { name: Schema.String },
  SavedView: { name: Schema.String },
  FailedSaveView: { message: Schema.String },
});

/** Saves the list as it is narrowed now, under a name, as the person's own. */
export class SaveView extends Command.Service<SaveView>()("views/SaveView", {
  args: {
    environmentId: EnvironmentId,
    name: Schema.String,
    screen: SavedViewScreen,
    search: SavedViewSearch,
  },
  success: SaveViewMessage,
  invalidates: () => [SavedViewsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, ...payload }) =>
        api.savedViews.create({ params: { environmentId }, payload }).pipe(
          Effect.match({
            onSuccess: (view) => SaveViewMessage.SavedView({ name: view.name }),
            onFailure: (error) =>
              SaveViewMessage.FailedSaveView({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const SaveViewControlNoDeps = Html.component({
  name: "SaveView",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    screen: SavedViewScreen,
    /** What of the list's address a view keeps now (`searchOf`). */
    search: SavedViewSearch,
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    /** Why the last name sent was not saved, until another is sent. */
    error: Schema.NullOr(Schema.String),
    /** The name of the view just saved, said once. */
    saved: Schema.NullOr(Schema.String),
    /** How many this has saved: the form is keyed by it, so it starts empty. */
    count: Schema.Number,
  }),
  message: SaveViewMessage,
  // An open popover is not worth restoring with the page.
  restore: false,
}).make({
  init: () => ({ open: false, error: null, saved: null, count: 0 }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true, error: null, saved: null }),
    RequestedClose: ($) => $.evolve({ open: false, error: null }),
    SubmittedName: ($, { name }) =>
      Result.match(SavedViews.readName(name), {
        onFailure: (refused) => $.evolve({ error: refused.message }),
        onSuccess: (kept) =>
          $.evolve({ error: null }).run(
            SaveView.make({
              environmentId: $.props.environmentId,
              name: kept,
              screen: $.props.screen,
              search: $.props.search,
            }),
          ),
      }),
    SavedView: ($, { name }) =>
      $.evolve({
        open: false,
        error: null,
        saved: name,
        count: (count) => count + 1,
      }),
    FailedSaveView: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const nothing = Object.keys(h.props.search).length === 0;
    const saving = h.isRunning(SaveView);
    return h.div.attr("data-slot", "save-view").children(
      Popover(h, {
        props: {
          open: model.open && !nothing,
          side: "bottom",
          align: "end",
          sideOffset: 4,
        },
        onEmit: {
          RequestedOpen: () => SaveViewMessage.RequestedOpen(),
          RequestedClose: () => SaveViewMessage.RequestedClose(),
          Settled: () => undefined,
        },
        view: (popover) =>
          h.div.children(
            popover
              .trigger({
                element: h.button.class(
                  buttonVariants({ variant: "outline", size: "sm" }),
                ),
              })
              .attrs({
                disabled: nothing ? "" : undefined,
                title: nothing
                  ? "Narrow the list first: there is nothing to save."
                  : undefined,
              })
              .children(Icons.Bookmark(h, 13), "Save view"),
            popover.portal(h.dialog)?.children(
              PopoverPositioner(h, popover).children(
                PopoverPopup(h, popover).children(
                  PopoverTitle(h, popover).children("Save this view"),
                  Hint(h, { class: cn("mb-2.5") }).children(
                    "Its filters, kept in your sidebar for this environment. Only you see it.",
                  ),
                  h.form
                    .key(`save:${model.count}`)
                    .attrs({ "aria-label": "Save this view", novalidate: "" })
                    .class(cn("flex gap-2"))
                    .on("submit", ({ entries }) =>
                      SaveViewMessage.SubmittedName({
                        name: field(entries, "name"),
                      }),
                    )
                    .children(
                      popover
                        .initialFocus(
                          h.input.class(
                            inputVariants({
                              size: "sm",
                              class: cn("min-w-0 flex-1"),
                            }),
                          ),
                        )
                        .attrs({
                          name: "name",
                          type: "text",
                          placeholder: "Failed to app",
                          "aria-label": "Name of the view",
                          "aria-invalid":
                            model.error === null ? undefined : "true",
                          autocomplete: "off",
                          maxlength: String(SavedViews.maxNameLength),
                        }),
                      Button(h, {
                        size: "sm",
                        loading: saving,
                        props: { type: "submit" },
                      }).children("Save"),
                    ),
                  model.error !== null &&
                    Hint(h, { tone: "destructive", class: cn("mt-1.5") })
                      .attr("role", "alert")
                      .children(model.error),
                ),
              ),
            ),
          ),
      }),
      h.span
        .class(cn("sr-only"))
        .attr("role", "status")
        .children(
          model.saved === null ? "" : `Saved the view "${model.saved}".`,
        ),
    );
  },
});

export const SaveViewControl = SaveViewControlNoDeps.pipe(
  Component.provide([SaveView.layer]),
);
