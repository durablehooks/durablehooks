/**
 * The sidebar's "Saved views": the person's own views of this
 * environment's lists (`ListSavedViews`), each a link to its list as it
 * was saved (`domain/SavedViews.ts`, `routeOf`), marked current while that
 * is the list shown, whatever its page or the request open beside it.
 * Nothing is drawn while there are none: "Save view", in a list's filter
 * bar, is where one is made.
 *
 * Each has a small menu: Rename (a field in its place, read when it is
 * sent), "Update to the current filters" (only on its own list, narrowed
 * otherwise: it saves the view again with what is shown), and Remove,
 * asked first. It keeps to itself which menu is open, which view is being
 * renamed or asked about, and what the last change said went wrong; the
 * views themselves stay in the query's result.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  type SavedView,
  SavedViewId,
  SavedViewSearch,
} from "@durablehooks/tenancy/domain/SavedView";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { AlertDialog, Menu } from "@effect/ui-kit";
import { Effect, Layer, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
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
import { Button, buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { inputVariants } from "#ui/input";
import {
  MenuItem,
  MenuPopup,
  MenuPositioner,
  MenuSeparator,
  MenuTrigger,
} from "#ui/menu";
import { SidebarItem, SidebarSection } from "#ui/sidebar";
import { field } from "../domain/Form.ts";
import * as SavedViews from "../domain/SavedViews.ts";
import { ListSavedViews } from "../queries/ListSavedViews.ts";
import { SavedViewsTag } from "../queries/tags.ts";
import { EnvironmentRoute, href } from "../routes.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";

/** What a view's menu offers. */
const MenuAction = Schema.Literals(["rename", "update", "remove"]);

export const SavedViewsNavMessage = UiSchema.TaggedEnum({
  RequestedOpenMenu: { id: SavedViewId },
  RequestedCloseMenu: {},
  PickedAction: { id: SavedViewId, action: Schema.String },
  SubmittedRename: { name: Schema.String },
  CancelledRename: {},
  CancelledRemove: {},
  ClickedConfirmRemove: {},
  /** A rename, an update or a removal ended; `message` says why it failed. */
  CompletedChange: { message: Schema.NullOr(Schema.String) },
});

/** What a change's answer says to this section. */
const completed = <A, E>(call: Effect.Effect<A, E>) =>
  call.pipe(
    Effect.match({
      onSuccess: () => SavedViewsNavMessage.CompletedChange({ message: null }),
      onFailure: (error) =>
        SavedViewsNavMessage.CompletedChange({
          message: Failure.from(error).message,
        }),
    }),
  );

export class RenameSavedView extends Command.Service<RenameSavedView>()(
  "views/RenameSavedView",
  {
    args: {
      environmentId: EnvironmentId,
      viewId: SavedViewId,
      name: Schema.String,
    },
    success: SavedViewsNavMessage,
    invalidates: () => [SavedViewsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, viewId, name }) =>
        completed(
          api.savedViews.update({
            params: { environmentId, viewId },
            payload: { name },
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** Saves a view again with the list as it is narrowed now. */
export class UpdateSavedView extends Command.Service<UpdateSavedView>()(
  "views/UpdateSavedView",
  {
    args: {
      environmentId: EnvironmentId,
      viewId: SavedViewId,
      search: SavedViewSearch,
    },
    success: SavedViewsNavMessage,
    invalidates: () => [SavedViewsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, viewId, search }) =>
        completed(
          api.savedViews.update({
            params: { environmentId, viewId },
            payload: { search },
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export class RemoveSavedView extends Command.Service<RemoveSavedView>()(
  "views/RemoveSavedView",
  {
    args: { environmentId: EnvironmentId, viewId: SavedViewId },
    success: SavedViewsNavMessage,
    invalidates: () => [SavedViewsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, viewId }) =>
        completed(api.savedViews.remove({ params: { environmentId, viewId } }));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

const isMenuAction = Schema.is(MenuAction);

/** The field a view is renamed in, which has the keyboard once it is shown. */
const RenameRef = Html.ref("RenameView", "input");

export const SavedViewsNavNoDeps = Html.component({
  name: "SavedViewsNav",
  props: Schema.Struct({
    /** The address shown: a view of it is current, and can be updated to it. */
    route: EnvironmentRoute,
  }),
  model: Schema.Struct({
    /** The view whose menu is open. */
    menu: Schema.NullOr(SavedViewId),
    /** The view being renamed, until it is saved or left. */
    renaming: Schema.NullOr(SavedViewId),
    /** The view the person asked to remove, until they confirm or cancel. */
    removing: Schema.NullOr(SavedViewId),
    /** What the last change said went wrong. */
    error: Schema.NullOr(Schema.String),
  }),
  message: SavedViewsNavMessage,
  restore: false,
  queries: {
    views: {
      query: ListSavedViews,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
  },
}).make({
  init: () => ({ menu: null, renaming: null, removing: null, error: null }),
  update: {
    RequestedOpenMenu: ($, { id }) => $.evolve({ menu: id }),
    RequestedCloseMenu: ($) => $.evolve({ menu: null }),
    PickedAction: ($, { id, action }) => {
      const closed = $.evolve({ menu: null, error: null });
      if (!isMenuAction(action)) return closed;
      switch (action) {
        case "rename":
          return $.evolve({ menu: null, error: null, renaming: id }).run(
            HtmlCommand.Focus.make({ ref: RenameRef }).pipe(Command.asNoop),
          );
        case "remove":
          return $.evolve({ menu: null, error: null, removing: id });
        case "update":
          return closed.run(
            UpdateSavedView.make({
              environmentId: $.props.route.params.environmentId,
              viewId: id,
              search: SavedViews.searchOf($.props.route),
            }),
          );
      }
    },
    SubmittedRename: ($, { name }) => {
      const renaming = $.model.renaming;
      if (renaming === null) return $.model;
      return Result.match(SavedViews.readName(name), {
        onFailure: (refused) => $.evolve({ error: refused.message }),
        onSuccess: (kept) =>
          $.evolve({ renaming: null, error: null }).run(
            RenameSavedView.make({
              environmentId: $.props.route.params.environmentId,
              viewId: renaming,
              name: kept,
            }),
          ),
      });
    },
    CancelledRename: ($) => $.evolve({ renaming: null, error: null }),
    CancelledRemove: ($) => $.evolve({ removing: null }),
    ClickedConfirmRemove: ($) =>
      $.model.removing === null
        ? $.model
        : $.evolve({ removing: null }).run(
            RemoveSavedView.make({
              environmentId: $.props.route.params.environmentId,
              viewId: $.model.removing,
            }),
          ),
    CompletedChange: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const { route } = h.props;
    const { environmentId } = route.params;
    const views = AsyncResult.isSuccess(h.queries.views)
      ? h.queries.views.value
      : [];
    // A read that failed says so in a line: the screens still work.
    if (AsyncResult.isFailure(h.queries.views)) {
      return SidebarSection(h, { heading: "Saved views" }).children(
        h.p
          .class(cn("px-2 text-xs text-muted-foreground"))
          .attr("data-slot", "saved-views-error")
          .children("Your saved views could not be read."),
      );
    }
    if (views.length === 0) {
      return h.div.attr("hidden", "");
    }
    const removing = views.find((view) => view.id === model.removing);

    const menuOf = (view: SavedView, current: boolean) => {
      const updatable = SavedViews.canUpdate(view, route);
      return Menu(h, {
        key: `menu:${view.id}`,
        props: {
          open: model.menu === view.id,
          items: [
            { value: "rename", label: "Rename" },
            ...(updatable
              ? [{ value: "update", label: "Update to the current filters" }]
              : []),
            { value: "remove", label: "Remove" },
          ],
          align: "start",
          side: "bottom",
          sideOffset: 4,
          modal: false,
        },
        onEmit: {
          RequestedOpen: () =>
            SavedViewsNavMessage.RequestedOpenMenu({ id: view.id }),
          RequestedClose: () => SavedViewsNavMessage.RequestedCloseMenu(),
          Picked: ({ value }) =>
            SavedViewsNavMessage.PickedAction({ id: view.id, action: value }),
          Highlighted: () => undefined,
          RequestedQuery: () => undefined,
          Settled: () => undefined,
        },
        view: (menu) =>
          h.div.children(
            MenuTrigger(h, menu, {
              variant: "ghost",
              size: "icon-sm",
              class: cn(
                "absolute top-1/2 right-1 size-6 -translate-y-1/2 text-muted-foreground",
                // Shown on the row's hover or focus, and always where
                // nothing hovers; open, it stays.
                "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[popup-open]:opacity-100 max-md:opacity-100",
                current && "hover:bg-background",
              ),
            })
              .attr("aria-label", `More for the view ${view.name}`)
              .children(Icons.Ellipsis(h, 14)),
            MenuPositioner(h, menu).children(
              MenuPopup(h, menu)
                .attr("aria-label", view.name)
                .children(
                  MenuItem(h, menu, { value: "rename" }).children("Rename"),
                  updatable &&
                    MenuItem(h, menu, { value: "update" }).children(
                      "Update to the current filters",
                    ),
                  MenuSeparator(h, menu),
                  MenuItem(h, menu, {
                    value: "remove",
                    variant: "destructive",
                  }).children("Remove"),
                ),
            ),
          ),
      });
    };

    const renameForm = (view: SavedView) =>
      h.form
        .key(`rename:${view.id}`)
        .attrs({ "aria-label": `Rename ${view.name}`, novalidate: "" })
        .attr("data-slot", "rename-view")
        .class(cn("flex flex-col gap-1.5 px-1 py-1"))
        .on("submit", ({ entries }) =>
          SavedViewsNavMessage.SubmittedRename({
            name: field(entries, "name"),
          }),
        )
        .children(
          h.input
            .ref(RenameRef)
            .class(inputVariants({ size: "sm" }))
            .attrs({
              name: "name",
              type: "text",
              value: view.name,
              "aria-label": "New name of the view",
              maxlength: String(SavedViews.maxNameLength),
              autocomplete: "off",
            }),
          h.div.class(cn("flex gap-1.5")).children(
            Button(h, { size: "sm", props: { type: "submit" } }).children(
              "Save",
            ),
            Button(h, {
              variant: "ghost",
              size: "sm",
              onPress: SavedViewsNavMessage.CancelledRename(),
            }).children("Cancel"),
          ),
        );

    return SidebarSection(h, { heading: "Saved views" }).children(
      h.ul
        .attr("aria-label", "Saved views")
        .attr("data-slot", "saved-views")
        .class(cn("flex flex-col gap-0.5"))
        .children(
          views.map((view) => {
            const current = SavedViews.isCurrent(view, route);
            return h.li
              .key(view.id)
              .class(cn("group relative"))
              .children(
                model.renaming === view.id
                  ? renameForm(view)
                  : [
                      SidebarItem(h, {
                        href: href(SavedViews.routeOf(environmentId, view)),
                        label: view.name,
                        current,
                        icon: Icons.Bookmark(h, 15),
                        class: cn("pr-8"),
                      }).attr("title", view.name),
                      menuOf(view, current),
                    ],
              );
          }),
        ),
      model.error !== null &&
        h.p
          .class(cn("px-2 pt-1 text-xs text-destructive"))
          .attr("role", "alert")
          .children(model.error),
      AlertDialog(h, {
        props: { open: model.removing !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => SavedViewsNavMessage.CancelledRemove(),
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
                  size: "sm",
                  class: cn("data-[ending-style]:transition-none"),
                }).children(
                  AlertDialogHeader(h).children(
                    AlertDialogTitle(h, alertDialog).children(
                      `Remove "${removing?.name ?? "this view"}"?`,
                    ),
                    AlertDialogDescription(h, alertDialog).children(
                      "It goes from your sidebar. The list itself, and everything in it, stays as it is.",
                    ),
                  ),
                  AlertDialogFooter(h).children(
                    alertDialog
                      .initialFocus(
                        alertDialog.close(
                          h.button.class(
                            buttonVariants({ variant: "outline" }),
                          ),
                        ),
                      )
                      .children("Keep it"),
                    Button(h, {
                      variant: "destructive",
                      onPress: SavedViewsNavMessage.ClickedConfirmRemove(),
                    }).children("Remove view"),
                  ),
                ),
              ),
            ),
          ),
      }),
    );
  },
});

export const SavedViewsNav = SavedViewsNavNoDeps.pipe(
  Component.provide([
    ListSavedViews.layer,
    RenameSavedView.layer,
    UpdateSavedView.layer,
    RemoveSavedView.layer,
  ]),
);
