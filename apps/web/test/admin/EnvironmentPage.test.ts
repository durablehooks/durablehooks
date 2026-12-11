/**
 * One environment's screen: what an operator is shown to decide on, and
 * what each action asks before it is done. It is given what the API would
 * have answered, and sent what an operator would do.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Component, Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Filter, FilterEvents } from "#ui/filter";
import {
  OperatorActivity,
  type OperatorDeliveryPage,
  type OperatorEnvironment,
  OperatorPresence,
  type OperatorSources,
} from "@durablehooks/api/AdminApi";
import type { OperatorLogPage } from "@durablehooks/tenancy/application/OperatorLog";
import { EnvironmentRecord } from "@durablehooks/tenancy/application/TenantDirectory";
import { DateTime, Effect } from "effect";
import { ActionName } from "@durablehooks/tenancy/domain/OperatorAction";
import {
  DeleteEnvironment,
  EnvironmentPageMessage,
  EnvironmentPageNoDeps,
  ReadEnvironmentAgain,
  ReadEnvironmentUsageAgain,
  ResumeEnvironment,
  RevokeKey,
  SuspendEnvironment,
} from "../../src/admin/pages/environments/EnvironmentPage.ts";
import {
  DirectoryTag,
  LogTag,
  UsageTag,
} from "../../src/admin/queries/tags.ts";
import { AdminRoute } from "../../src/admin/routes.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import {
  deliveryPage,
  entry,
  environment,
  environmentId,
  environmentUsage,
  figure,
  keyId,
  now,
  operatorDelivery,
  operatorEnvironment,
  operatorSource,
  operatorSources,
  slug,
  workspace,
  workspaceId,
} from "./fixtures.ts";
import { chip, chipLabels, choicesOf } from "../ui/chips.ts";

const route = (window?: "1h" | "24h" | "7d") =>
  AdminRoute.Environment({
    params: { environmentId },
    search: window === undefined ? {} : { window },
  });

const props = { route: route(), now };

const suspendedAt = DateTime.makeUnsafe("2026-11-27T10:00:00Z");
const suspended = operatorEnvironment({ suspended: true, suspendedAt });

const none: OperatorLogPage = { items: [], next: null };

interface Given {
  readonly route?: ReturnType<typeof route>;
  readonly deliveries?: OperatorDeliveryPage;
  readonly history?: OperatorLogPage;
  readonly suspension?: OperatorLogPage;
  readonly sources?: OperatorSources;
}

/**
 * The screen with each of its reads answered: the environment, a page of
 * its deliveries, its history, and while it is suspended, who suspended it.
 * Its usage is a read of its own, left unanswered here.
 */
const open = (environment: OperatorEnvironment, given: Given = {}) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(EnvironmentPageNoDeps, {
      route: given.route ?? route(),
      now,
    });
    s.keepPending("usage");
    if (given.sources === undefined) {
      s.keepPending("sources");
    } else {
      s.loaded("sources", given.sources);
    }
    s.loaded("environment", environment);
    s.loaded("deliveries", given.deliveries ?? deliveryPage);
    s.loaded("history", given.history ?? none);
    if (environment.suspended) {
      s.loaded("suspension", given.suspension ?? none);
    }
    return s;
  });

/** The same, as a story. */
const tell = (environment: OperatorEnvironment, given: Given = {}) =>
  Effect.gen(function* () {
    const story = yield* Story.make(EnvironmentPageNoDeps, {
      route: given.route ?? route(),
      now,
    });
    story.keepPending("usage");
    story.keepPending("sources");
    story.loaded("environment", environment);
    story.loaded("deliveries", given.deliveries ?? deliveryPage);
    story.loaded("history", given.history ?? none);
    if (environment.suspended) {
      story.loaded("suspension", given.suspension ?? none);
    }
    return story;
  });

describe("EnvironmentPage", () => {
  it.effect(
    "shows whose it is, its state, its activity, its deliveries and its keys",
    () =>
      Effect.gen(function* () {
        const s = yield* open(operatorEnvironment());

        s.expect(HtmlLocator.role("heading", { name: "production" })).toExist();
        // Whose it is is the breadcrumb's, once; an environment that is
        // not suspended says nothing of its state.
        s.expect(HtmlLocator.role("link", { name: "Acme" })).toHaveCount(1);
        s.expect(Locator.text(slug)).toExist();
        s.expect(Locator.text(environmentId)).toExist();
        // "Active" is its key's state alone.
        s.expect(Locator.text("Active")).toHaveCount(1);
        s.expect(Locator.text("Online")).toExist();
        s.expect(Locator.attr("data-slot", "suspended-banner")).toBeAbsent();
        s.expect(HtmlLocator.role("button", { name: "Suspend" })).toExist();
        s.expect(HtmlLocator.role("button", { name: "Resume" })).toBeAbsent();

        // The activity, over the window in the address.
        s.expect(Locator.attr("data-slot", "stat-value")).toHaveCount(5);
        s.expect(Locator.text("1,204")).toExist();
        // Received, against the window before: the change, and what it is
        // against for a pointer that rests on it.
        s.expect(figure("Received")).toHaveText(/1,204\+9\.5%/);
        s.expect(figure("Received")).toHaveAttribute(
          "title",
          "Against the day before",
        );
        s.expect(Locator.text("61 ms")).toExist();
        s.expect(Locator.text("p95 412 ms")).toExist();
        s.expect(HtmlLocator.role("link", { name: "24h" })).toHaveAttribute(
          "aria-current",
          "true",
        );
        s.expect(HtmlLocator.role("link", { name: "7d" })).toHaveAttribute(
          "href",
          `/environments/${environmentId}?window=7d`,
        );

        // Each delivery: who sends it, the destination's host and no more.
        s.expect(Locator.text("hooks.acme.test:8443")).toExist();
        s.expect(Locator.text("Listening machine")).toExist();
        s.expect(Locator.text("Dispatcher")).toExist();
        s.expect(Locator.text("Internal Server Error")).toExist();
        s.expect(Locator.text(" · 212 ms")).toExist();

        // The keys, and only an active one can be revoked.
        s.expect(Locator.text("dh_Ab3dE9…")).toExist();
        s.expect(HtmlLocator.role("button", { name: "Revoke ci" })).toExist();
        s.expect(
          HtmlLocator.role("button", { name: "Revoke old laptop" }),
        ).toBeAbsent();
        s.expect(Locator.text("Revoked 12 Nov 2026")).toExist();
        // Nothing leads to a body: there is none to show.
        s.expect(Locator.attr("data-slot", "row-link")).toBeAbsent();
      }),
  );

  it.effect(
    "makes a suspended environment impossible to miss, from the object's answer",
    () =>
      Effect.gen(function* () {
        const s = yield* open(suspended);

        // Said once, by the banner that resumes it.
        s.expect(Locator.attr("data-slot", "suspended")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "suspended-banner")).toHaveText(
          /Suspended 2h ago.*Resume/,
        );
        // Resumed from the banner, the one place it is offered.
        s.expect(HtmlLocator.role("button", { name: "Resume" })).toHaveCount(1);
        s.expect(HtmlLocator.role("button", { name: "Suspend" })).toBeAbsent();
      }),
  );

  it.effect(
    "says a delivery waiting to be retried is retrying, and when it is tried next",
    () =>
      Effect.gen(function* () {
        const { activity } = operatorEnvironment();
        const s = yield* open(
          operatorEnvironment({
            activity: new OperatorActivity({
              ...activity,
              retried: 3,
              sources: activity.sources.map((source) => ({
                ...source,
                retried: source.source === "stripe" ? 3 : 0,
              })),
            }),
          }),
          {
            deliveries: {
              items: [
                operatorDelivery(5, {
                  status: "pending",
                  completedAt: null,
                  attemptCount: 2,
                  lastOutcome: "Responded",
                  responseStatus: 503,
                  readyAt: DateTime.makeUnsafe("2026-11-27T12:04:00Z"),
                }),
                // Cancelled by its tenant: never attempted again.
                operatorDelivery(7, {
                  status: "cancelled",
                  attemptCount: 1,
                  lastOutcome: "Responded",
                  responseStatus: 503,
                }),
                // Its wait is over: it is owed an attempt now.
                operatorDelivery(6, {
                  status: "pending",
                  completedAt: null,
                  attemptCount: 1,
                  lastOutcome: "TimedOut",
                  responseStatus: null,
                  readyAt: DateTime.makeUnsafe("2026-11-27T11:59:00Z"),
                }),
              ],
              next: null,
            },
          },
        );

        s.expect(Locator.text("Retrying")).toHaveCount(1);
        s.expect(Locator.text("Cancelled")).toExist();
        s.expect(Locator.text(" · next attempt in 4 min")).toExist();
        s.expect(Locator.text("Pending")).toExist();
        s.expect(figure("Pending")).toHaveAttribute(
          "title",
          "3 attempts retried in the last day",
        );
        // What waits is its own figure, not counted as delivered.
        s.expect(figure("Pending")).toHaveText("Pending2");
        s.expect(figure("Delivered")).toHaveText(/^Delivered[\d,]+$/);
        s.expect(
          HtmlLocator.role("columnheader", { name: "Retried" }),
        ).toExist();
      }),
  );

  it.effect("goes by the object's answer, not the directory's copy", () =>
    Effect.gen(function* () {
      // The directory says suspended; the object, which enforces it, does not.
      const s = yield* open(
        operatorEnvironment({
          record: new EnvironmentRecord({
            environment: environment({ suspendedAt }),
            workspace,
            keys: [],
          }),
        }),
      );

      s.expect(Locator.attr("data-slot", "suspended-banner")).toBeAbsent();
      s.expect(HtmlLocator.role("button", { name: "Suspend" })).toExist();
    }),
  );

  it.effect(
    "says when nobody is listening, and when nothing was received",
    () =>
      Effect.gen(function* () {
        const { activity } = operatorEnvironment();
        const s = yield* open(
          operatorEnvironment({
            presence: new OperatorPresence({
              listening: false,
              online: false,
              connectedAt: null,
              heardAt: null,
            }),
            activity: new OperatorActivity({
              ...activity,
              received: 0,
              delivered: 0,
              failed: 0,
              pending: 0,
              responseMillis: null,
              sources: [],
              steps: [],
              destinations: [],
            }),
            record: new EnvironmentRecord({
              environment: environment(),
              workspace: null,
              keys: [],
            }),
          }),
          { deliveries: { items: [], next: null } },
        );

        s.expect(Locator.text("Not listening")).toExist();
        s.expect(Locator.text("Nothing sent")).toExist();
        s.expect(Locator.text("Nothing received")).toExist();
        s.expect(Locator.text("No deliveries yet")).toExist();
        s.expect(Locator.text("No API keys")).toExist();
        // No attempt, no response time: a dash, and nothing under it.
        s.expect(figure("Median response")).toHaveText("Median response—");
        // Its workspace is gone: said, since no breadcrumb names it.
        s.expect(Locator.text("Deleted")).toExist();
      }),
  );

  it.effect("says it is loading, gone, or out of reach with a retry", () =>
    Effect.gen(function* () {
      const loading = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      loading.keepPending("sources");
      loading.keepPending("usage");
      loading.keepPending("environment");
      loading.keepPending("deliveries");
      loading.keepPending("history");
      loading.expect(Locator.text("Loading…")).toExist();

      const gone = yield* HtmlScene.make(EnvironmentPageNoDeps, props);

      gone.keepPending("sources");
      const missing = new Failure({
        reason: "not-found",
        message: "No such environment.",
      });
      gone.loadFailed("environment", missing);
      gone.loadFailed("deliveries", missing);
      gone.loaded("history", none);
      gone.loadFailed("usage", missing);
      gone
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/No such environment.*Open Workspaces/);

      // A 503 for the whole view: the object could not be reached.
      const unreachable = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      unreachable.keepPending("sources");
      unreachable.keepPending("usage");
      const down = new Failure({
        reason: "unreachable",
        message: "The environment could not be reached. Try again.",
      });
      unreachable.loadFailed("environment", down);
      unreachable.loadFailed("deliveries", down);
      unreachable.loaded("history", none);
      unreachable
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/This could not be loaded.*could not be reached/);
      unreachable
        .click(HtmlLocator.role("button", { name: "Try again" }))
        .expectExact(ReadEnvironmentAgain);
      expect(unreachable.pending[0]?.command.invalidates).toEqual([
        DirectoryTag,
      ]);
      unreachable.resolve(ReadEnvironmentAgain, Component.noop);
    }),
  );

  it.effect(
    "suspends only once asked and given a reason, and the log hears of it",
    () =>
      Effect.gen(function* () {
        const story = yield* tell(operatorEnvironment());
        story.send(EnvironmentPageMessage.ClickedSuspend());
        expect(story.model.asking).toBe("suspend");
        story.expectNone();

        // A reason is required: the log keeps it.
        story.send(EnvironmentPageMessage.SubmittedSuspendForm({}));
        expect(story.model.error).toMatch(/Enter a reason/);
        story.expectNone();

        story
          .send(
            EnvironmentPageMessage.SubmittedSuspendForm({
              reason: "Sending spam",
            }),
          )
          .expectExact(SuspendEnvironment);
        expect(story.pending[0]?.command.args).toEqual({
          environmentId,
          reason: "Sending spam",
        });
        expect(story.pending[0]?.command.invalidates).toEqual([
          DirectoryTag,
          LogTag,
        ]);
        story.resolve(
          SuspendEnvironment,
          EnvironmentPageMessage.SucceededChangeEnvironment(),
        );
        expect(story.model.asking).toBeNull();
      }),
  );

  it.effect("asks before it suspends, in plain words", () =>
    Effect.gen(function* () {
      const s = yield* open(operatorEnvironment());
      s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();
      s.click(HtmlLocator.role("button", { name: "Suspend" })).expectNone();

      s.expect(Locator.text("Suspend production?")).toExist();
      s.expect(Locator.attr("data-slot", "consequences")).toHaveText(
        /refused with 403, and nothing is sent.*can still sign in and read/,
      );
      s.expect(
        HtmlLocator.role("button", { name: "Suspend environment" }),
      ).toExist();
    }),
  );

  it.effect(
    "resumes, saying what goes out and what is failed, and keeps asking if it fails",
    () =>
      Effect.gen(function* () {
        const s = yield* open(suspended);
        s.click(HtmlLocator.role("button", { name: "Resume" })).expectNone();
        s.expect(
          Locator.text(
            "It takes webhooks again, and what is pending goes out.",
          ),
        ).toExist();

        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", "  Cleared with the owner "]],
        }).expectExact(ResumeEnvironment);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          reason: "Cleared with the owner",
        });
        expect(s.pending[0]?.command.invalidates).toEqual([
          DirectoryTag,
          LogTag,
        ]);
        s.resolve(
          ResumeEnvironment,
          EnvironmentPageMessage.FailedChangeEnvironment({
            message: "The environment could not be reached. Try again.",
          }),
        );
        s.expect(Locator.text("Resume production?")).toExist();
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "The environment could not be reached. Try again.",
        );
      }),
  );

  it.effect(
    "will not confirm a delete until the slug is typed exactly, and looks destructive",
    () =>
      Effect.gen(function* () {
        const s = yield* open(operatorEnvironment());
        s.click(HtmlLocator.role("button", { name: "Delete" })).expectNone();

        const confirm = HtmlLocator.role("button", {
          name: "Delete environment",
        });
        const field = Locator.attr("name", "confirmation");
        s.expect(Locator.text("Delete production for good?")).toExist();
        s.expect(Locator.attr("data-slot", "consequences")).toHaveText(
          /requests, deliveries and attempts are destroyed.*API keys and its address stop working/,
        );
        // Red, as what cannot be undone is drawn.
        s.expect(confirm).toHaveAttribute("class", /bg-destructive/);
        s.expect(confirm).toBeDisabled();

        s.type(field, "k3v8q2x9");
        s.expect(confirm).toBeDisabled();
        s.type(field, `${slug}x`);
        s.expect(confirm).toBeDisabled();
        s.type(field, slug);
        s.expect(confirm).toBeDisabled(false);

        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [
            ["reason", "Asked to by its owner"],
            ["confirmation", slug],
          ],
        }).expectExact(DeleteEnvironment);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          slug,
          reason: "Asked to by its owner",
          workspaceId,
        });
        expect(s.pending[0]?.command.invalidates).toEqual([
          DirectoryTag,
          LogTag,
        ]);

        // A 409 from the server is said in the dialog, which stays open.
        s.resolve(
          DeleteEnvironment,
          EnvironmentPageMessage.FailedDeleteEnvironment({
            message: "That is not the environment's slug.",
          }),
        );
        s.expect(Locator.text("Delete production for good?")).toExist();
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "That is not the environment's slug.",
        );
      }),
  );

  it.effect(
    "refuses a delete whose slug does not match, without asking the API",
    () =>
      Effect.gen(function* () {
        const story = yield* tell(operatorEnvironment());
        story
          .send(EnvironmentPageMessage.ClickedDelete())
          .send(EnvironmentPageMessage.UpdatedDeleteSlug({ value: "nope" }))
          .send(EnvironmentPageMessage.SubmittedDeleteForm({ reason: "Gone" }));
        expect(story.model.error).toMatch(/slug exactly/);
        story.expectNone();

        // Cancelling forgets what was typed.
        story.send(EnvironmentPageMessage.CancelledAction());
        expect(story.model).toEqual({
          asking: null,
          revoking: null,
          error: null,
          typedSlug: "",
        });
      }),
  );

  it.effect("goes to the workspace once the environment is deleted", () =>
    Effect.gen(function* () {
      const story = yield* tell(operatorEnvironment());
      story
        .send(EnvironmentPageMessage.ClickedDelete())
        .send(EnvironmentPageMessage.UpdatedDeleteSlug({ value: slug }))
        .send(EnvironmentPageMessage.SubmittedDeleteForm({ reason: "Gone" }))
        .expectExact(DeleteEnvironment);
      story.resolve(
        DeleteEnvironment,
        EnvironmentPageMessage.SucceededDeleteEnvironment({ workspaceId }),
      );
      expect(story.model.asking).toBeNull();
      story.expectExact(Router.Push);
      expect(story.pending[0]?.command.args).toEqual({
        route: AdminRoute.Workspace({ params: { workspaceId } }),
      });
      story.resolve(Router.Push, "navigated");
    }),
  );

  it.effect("revokes a key with a reason, after naming it", () =>
    Effect.gen(function* () {
      const s = yield* open(operatorEnvironment());
      s.click(HtmlLocator.role("button", { name: "Revoke ci" })).expectNone();
      s.expect(Locator.text('Revoke the key "ci"?')).toExist();

      s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
        entries: [["reason", "Leaked in a public repository"]],
      }).expectExact(RevokeKey);
      expect(s.pending[0]?.command.args).toEqual({
        keyId,
        reason: "Leaked in a public repository",
      });
      expect(s.pending[0]?.command.invalidates).toEqual([DirectoryTag, LogTag]);
      s.resolve(RevokeKey, EnvironmentPageMessage.SucceededRevokeKey());
      s.expect(Locator.text('Revoke the key "ci"?')).toBeAbsent();
    }),
  );

  it.effect("shows the window the address names", () =>
    Effect.gen(function* () {
      const s = yield* open(operatorEnvironment(), { route: route("7d") });
      s.expect(HtmlLocator.role("link", { name: "7d" })).toHaveAttribute(
        "aria-current",
        "true",
      );
      s.expect(figure("Received")).toHaveAttribute(
        "title",
        "Against the week before",
      );
      s.expect(Locator.text("Deliveries per 6 hours")).toExist();
    }),
  );

  it.effect("draws what settled in each step of the window", () =>
    Effect.gen(function* () {
      const s = yield* open(operatorEnvironment());

      s.expect(Locator.text("Deliveries per hour")).toExist();
      s.expect(
        HtmlLocator.role("list", { name: "Deliveries per hour" }),
      ).toExist();
      s.expect(HtmlLocator.role("listitem")).toHaveCount(2);
      s.expect(
        Locator.attr("aria-label", "11:00 UTC: 590 delivered, 10 failed"),
      ).toExist();
    }),
  );

  it.effect(
    "counts by host, and never names a destination routing no longer has",
    () =>
      Effect.gen(function* () {
        const s = yield* open(operatorEnvironment());

        s.expect(Locator.text("Destinations")).toExist();
        s.expect(HtmlLocator.role("columnheader", { name: "Host" })).toExist();
        s.expect(Locator.text("hooks.acme.test:8443")).toExist();
        s.expect(Locator.text("No longer in routing")).toExist();
        s.expect(Locator.text("1,000")).toExist();
        s.expect(Locator.text("190")).toExist();
      }),
  );

  it.effect(
    "on a phone, says under each row what its hidden columns would",
    () =>
      Effect.gen(function* () {
        const s = yield* open(operatorEnvironment(), {
          sources: operatorSources([
            operatorSource(),
            operatorSource({
              name: "github",
              verify: {
                scheme: "github",
                title: "GitHub",
                pattern: "hmac",
                mode: "report",
              },
              secretSet: false,
            }),
          ]),
        });
        for (const line of [
          "Stripe · Secret set",
          "GitHub · Report · No secret",
          "github → hooks.acme.test:8443",
          "stripe → api.acme.test",
          "dh_Ab3dE9… · Used 30m ago",
          "dh_Zx81Qp… · Never used",
        ]) {
          s.expect(Locator.text(line, { exact: true })).toHaveAttribute(
            "data-slot",
            "phone-line",
          );
        }
      }),
  );

  it.effect(
    "narrows its deliveries to a state and pages them, in the address",
    () =>
      Effect.gen(function* () {
        const last = deliveryPage.items[1]!.id;
        const s = yield* open(operatorEnvironment(), {
          deliveries: { ...deliveryPage, next: last },
        });

        // One chip in the filter bar, at every state.
        expect(chipLabels(s)).toEqual(["State"]);
        expect(chip(s, "deliveries-state")?.value).toBe("");
        expect(choicesOf(chip(s, "deliveries-state"))).toEqual([
          "All",
          "Failed",
          "Pending",
          "Delivered",
          "Cancelled",
        ]);
        s.expect(HtmlLocator.role("link", { name: "Older" })).toHaveAttribute(
          "href",
          `/environments/${environmentId}?before=${last}`,
        );
        s.expect(HtmlLocator.role("link", { name: "Newest" })).toBeAbsent();

        // A page of failed ones keeps the state and the window as it pages.
        const failed = yield* open(operatorEnvironment(), {
          route: AdminRoute.Environment({
            params: { environmentId },
            search: { window: "7d", status: "failed", before: last },
          }),
        });
        expect(chip(failed, "deliveries-state")?.value).toBe("failed");
        failed
          .expect(HtmlLocator.role("link", { name: "Newest" }))
          .toHaveAttribute(
            "href",
            `/environments/${environmentId}?window=7d&status=failed`,
          );

        const none = yield* open(operatorEnvironment(), {
          route: AdminRoute.Environment({
            params: { environmentId },
            search: { status: "pending" },
          }),
          deliveries: { items: [], next: null },
        });
        none.expect(Locator.text("No deliveries match")).toExist();

        // A page that emptied while it was shown still leads back.
        const emptied = yield* open(operatorEnvironment(), {
          route: AdminRoute.Environment({
            params: { environmentId },
            search: { status: "pending", before: last },
          }),
          deliveries: { items: [], next: null },
        });
        emptied.expect(Locator.text("No older deliveries")).toExist();
        emptied
          .expect(HtmlLocator.role("link", { name: "Newest" }))
          .toHaveAttribute(
            "href",
            `/environments/${environmentId}?status=pending`,
          );

        // Another window keeps the state and the page of the deliveries.
        failed
          .expect(HtmlLocator.role("link", { name: "1h" }))
          .toHaveAttribute(
            "href",
            `/environments/${environmentId}?window=1h&status=failed&before=${last}`,
          );
      }),
  );

  it.effect(
    "a state picked narrows its deliveries from their newest, as a step of history",
    () =>
      Effect.gen(function* () {
        const s = yield* open(operatorEnvironment(), {
          route: AdminRoute.Environment({
            params: { environmentId },
            search: { window: "7d", before: deliveryPage.items[1]!.id },
          }),
        });
        s.childEmit(
          Filter,
          "deliveries-state",
          FilterEvents.Picked({ value: "failed" }),
        ).expectExact(Router.PatchSearch);
        expect(s.pending[0]?.command.args).toMatchObject({
          patch: { status: "failed", before: undefined },
          history: "push",
        });
        s.resolve(Router.PatchSearch, "navigated");
      }),
  );

  it.effect("asks for the deliveries the address names", () =>
    Effect.gen(function* () {
      const story = yield* tell(operatorEnvironment(), {
        route: AdminRoute.Environment({
          params: { environmentId },
          search: { status: "pending" },
        }),
      });
      expect(
        story.queryInfo.find((each) => each.name === "deliveries")?.args,
      ).toEqual({ environmentId, status: "pending", before: undefined });
    }),
  );

  it.effect("says who suspended it and why, beside since when", () =>
    Effect.gen(function* () {
      const s = yield* open(suspended, {
        suspension: {
          items: [
            // Suspended again since, while it already was: the pause, and
            // its time, are still the first one's.
            entry(5, {
              action: ActionName.make("environment.suspend"),
              target: { kind: "environment", id: environmentId },
              reason: "Still sending spam",
              operatorEmail: "ben@example.test",
              at: DateTime.add(suspendedAt, { minutes: 30 }),
              endedAt: DateTime.add(suspendedAt, { minutes: 30 }),
            }),
            // The one that made the pause; its end could not be recorded.
            entry(4, {
              action: ActionName.make("environment.suspend"),
              target: { kind: "environment", id: environmentId },
              reason: "Sending spam",
              operatorEmail: "ana@example.test",
              at: DateTime.subtract(suspendedAt, { seconds: 1 }),
              outcome: "started",
              endedAt: null,
            }),
            // An earlier suspension, long since resumed.
            entry(3, {
              action: ActionName.make("environment.suspend"),
              target: { kind: "environment", id: environmentId },
              reason: "A runaway destination",
              operatorEmail: "cy@example.test",
              at: DateTime.subtract(suspendedAt, { days: 3 }),
              endedAt: DateTime.subtract(suspendedAt, { days: 3 }),
            }),
          ],
          next: null,
        },
      });

      s.expect(Locator.attr("data-slot", "suspended-by")).toHaveText(
        "By ana@example.test: Sending spam",
      );
      s.expect(Locator.attr("data-slot", "suspended-banner")).toHaveText(
        /Suspended 2h ago.*By ana@example.test: Sending spam/,
      );
    }),
  );

  it.effect(
    "shows what operators did to it, and leads to the Log narrowed to it",
    () =>
      Effect.gen(function* () {
        const s = yield* open(operatorEnvironment(), {
          history: {
            items: [
              entry(3, {
                action: ActionName.make("environment.resume"),
                target: { kind: "environment", id: environmentId },
                reason: "Cleared with the owner",
              }),
              entry(2, {
                action: ActionName.make("environment.suspend"),
                target: { kind: "environment", id: environmentId },
                reason: "Sending spam",
                outcome: "failed",
              }),
            ],
            next: null,
          },
        });

        const history = Locator.attr("data-slot", "history");
        s.expect(history).toHaveText(
          /History.*Resume an environment.*Cleared with the owner.*Succeeded.*Suspend an environment.*Sending spam.*Failed/,
        );
        s.expect(
          HtmlLocator.role("link", { name: "Open in the Log" }),
        ).toHaveAttribute(
          "href",
          `/log?targetKind=environment&targetId=${environmentId}`,
        );
      }),
  );

  it.effect("reads its history, and who suspended it only while it is", () =>
    Effect.gen(function* () {
      const args = (
        story: {
          readonly queryInfo: ReadonlyArray<{ name: string; args: unknown }>;
        },
        name: string,
      ) => story.queryInfo.find((each) => each.name === name)?.args;
      const target = { kind: "environment", id: environmentId };

      const active = yield* tell(operatorEnvironment());
      expect(args(active, "history")).toEqual({ target, limit: 10 });
      expect(args(active, "suspension")).toBeUndefined();

      const stopped = yield* tell(suspended);
      expect(args(stopped, "suspension")).toEqual({
        target,
        action: "environment.suspend",
        limit: 10,
      });
    }),
  );

  it.effect(
    "shows what the ledger holds of it beside its live activity, and no second set of figures",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        s.keepPending("sources");
        s.loaded("deliveries", deliveryPage);
        s.loaded("history", none);
        s.loaded("environment", operatorEnvironment());
        s.loaded("usage", environmentUsage());

        const usage = Locator.attr("data-slot", "usage");
        s.expect(usage).toHaveText(/^Usage/);
        // Activity says what it did, live: usage does not say it again.
        s.expect(Locator.inside(usage, figure("Received"))).toBeAbsent();
        s.expect(
          HtmlLocator.role("list", { name: "Deliveries per day" }),
        ).toBeAbsent();
        s.expect(Locator.text("48.2 MB of 10 GB")).toExist();
        s.expect(
          HtmlLocator.role("meter", { name: "Storage of production" }),
        ).toHaveAttribute("aria-valuenow", "0.5");
        s.expect(Locator.text("5m ago")).toHaveAttribute(
          "title",
          "27 Nov, 11:55:00 UTC",
        );
        s.expect(Locator.text("Final report")).toBeAbsent();
        // The activity is still the object's, over its own window.
        s.expect(figure("Received")).toHaveText(/1,204\+9\.5%/);
      }),
  );

  it.effect("says when nothing was reported or measured yet", () =>
    Effect.gen(function* () {
      const never = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      never.keepPending("sources");
      never.loaded("deliveries", deliveryPage);
      never.loaded("history", none);
      never.loaded("environment", operatorEnvironment());
      never.loadFailed(
        "usage",
        new Failure({ reason: "not-found", message: "Never heard of it." }),
      );
      never.expect(Locator.text("Nothing reported yet")).toExist();

      const unmeasured = yield* HtmlScene.make(EnvironmentPageNoDeps, props);

      unmeasured.keepPending("sources");
      unmeasured.loaded("deliveries", deliveryPage);
      unmeasured.loaded("history", none);
      unmeasured.loaded("environment", operatorEnvironment());
      unmeasured.loaded(
        "usage",
        environmentUsage({ storage: null, lastReportAt: null }),
      );
      unmeasured.expect(Locator.text("Not measured yet")).toExist();
      unmeasured.expect(HtmlLocator.role("meter")).toBeAbsent();
    }),
  );

  it.effect(
    "keeps the live screen when its usage cannot be read, and reads it again",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        s.keepPending("sources");
        s.loaded("deliveries", deliveryPage);
        s.loaded("history", none);
        s.loaded("environment", operatorEnvironment());
        s.loadFailed(
          "usage",
          new Failure({
            reason: "unreachable",
            message: "The usage ledger could not answer.",
          }),
        );
        s.expect(Locator.text("1,204")).toExist();
        s.expect(HtmlLocator.role("button", { name: "Suspend" })).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "usage"),
            HtmlLocator.role("alert"),
          ),
        ).toHaveText(/The usage ledger could not answer/);
        s.click(HtmlLocator.role("button", { name: "Try again" })).expectExact(
          ReadEnvironmentUsageAgain,
        );
        expect(s.pending[0]?.command.invalidates).toEqual([UsageTag]);
        s.resolve(ReadEnvironmentUsageAgain, Component.noop);
      }),
  );

  it.effect("shows a deleted environment's usage, which the ledger keeps", () =>
    Effect.gen(function* () {
      const gone = new Failure({ reason: "not-found", message: "Gone." });
      const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      s.keepPending("sources");
      s.loadFailed("deliveries", gone);
      s.loaded("history", none);
      s.loadFailed("environment", gone);
      s.loaded(
        "usage",
        environmentUsage({
          finalReportAt: DateTime.makeUnsafe("2026-11-25T08:00:00Z"),
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        /This environment was deleted/,
      );
      s.expect(
        HtmlLocator.role("link", { name: "Open its workspace" }),
      ).toHaveAttribute("href", `/workspaces/${workspaceId}`);
      // When, once: its final report.
      s.expect(Locator.text("Final report")).toExist();
      s.expect(Locator.text("25 Nov, 08:00:00 UTC")).toHaveCount(1);
      // The ledger is all there is of it: its figures and chart, over 30 days.
      const usage = Locator.attr("data-slot", "usage");
      s.expect(Locator.inside(usage, figure("Received"))).toHaveText(
        /9,000.*\+50\.0%/,
      );
      // More failures than before is bad news, in its colour.
      s.expect(
        Locator.inside(figure("Failed"), Locator.attr("data-direction", "up")),
      ).toExist();
      s.expect(
        HtmlLocator.role("list", { name: "Deliveries per day" }),
      ).toExist();
      s.expect(
        HtmlLocator.role("listitem", {
          name: "27 Nov: 229 delivered, 60 failed",
        }),
      ).toExist();
      s.expect(HtmlLocator.role("button", { name: "Delete" })).toBeAbsent();

      // Never heard of by either: no such environment, and nothing more.
      const nowhere = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      nowhere.keepPending("sources");
      nowhere.loadFailed("deliveries", gone);
      nowhere.loaded("history", none);
      nowhere.loadFailed("environment", gone);
      nowhere.loadFailed("usage", gone);
      nowhere
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/No such environment/);
      nowhere.expect(Locator.attr("data-slot", "usage")).toBeAbsent();
    }),
  );

  it.effect(
    "for one the directory does not have, reads the ledger before saying there is no such environment, and offers to read it again",
    () =>
      Effect.gen(function* () {
        const gone = new Failure({ reason: "not-found", message: "Gone." });
        const usage = Locator.attr("data-slot", "usage");

        // The ledger has not answered yet.
        const reading = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        reading.keepPending("sources");
        reading.loadFailed("deliveries", gone);
        reading.loaded("history", none);
        reading.loadFailed("environment", gone);
        reading.keepPending("usage");
        reading
          .expect(HtmlLocator.role("alert"))
          .toHaveText(/Not in the directory/);
        reading.expect(Locator.text("No such environment")).toBeAbsent();
        reading
          .expect(Locator.inside(usage, Locator.text("Loading…")))
          .toExist();

        // The ledger could not answer: said in the Usage section, with a
        // retry, never as no such environment.
        const failed = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        failed.keepPending("sources");
        failed.loadFailed("deliveries", gone);
        failed.loaded("history", none);
        failed.loadFailed("environment", gone);
        failed.loadFailed(
          "usage",
          new Failure({
            reason: "unreachable",
            message: "The usage ledger could not answer.",
          }),
        );
        failed.expect(Locator.text("Not in the directory")).toExist();
        failed.expect(Locator.text("No such environment")).toBeAbsent();
        failed
          .expect(Locator.inside(usage, HtmlLocator.role("alert")))
          .toHaveText(/The usage ledger could not answer/);
        failed
          .click(HtmlLocator.role("button", { name: "Try again" }))
          .expectExact(ReadEnvironmentUsageAgain);
        expect(failed.pending[0]?.command.invalidates).toEqual([UsageTag]);
        failed.resolve(ReadEnvironmentUsageAgain, Component.noop);
      }),
  );

  describe("Verification", () => {
    const section = Locator.attr("data-slot", "verification");

    it.effect(
      "says how a source verifies, that it has a secret, and its day's verdicts",
      () =>
        Effect.gen(function* () {
          const s = yield* open(operatorEnvironment(), {
            sources: operatorSources([
              operatorSource({ heldNow: { count: 2, more: false } }),
            ]),
          });

          s.expect(
            HtmlLocator.role("heading", { name: "Verification" }),
          ).toExist();
          s.expect(section).toHaveText(
            /stripe.*Stripe.*Secret set.*118.*2.*2.*2/,
          );
          s.expect(Locator.attr("data-secret", "set")).toExist();
          s.expect(Locator.attr("data-slot", "report-mode")).toBeAbsent();
          s.expect(Locator.attr("data-slot", "no-secret")).toBeAbsent();
          // Never the secret, nor any of it: the API gives no more.
          s.expect(Locator.text("whsec_")).toBeAbsent();
          s.expect(Locator.text("secret ending")).toBeAbsent();
          s.expect(Locator.attr("data-slot", "unlisted-sources")).toBeAbsent();
        }),
    );

    it.effect(
      "says in one line how many more sources webhooks came from than are listed",
      () =>
        Effect.gen(function* () {
          const s = yield* open(operatorEnvironment(), {
            sources: operatorSources([operatorSource()], 12),
          });

          s.expect(Locator.attr("data-slot", "unlisted-sources")).toHaveText(
            "12 quieter sources not shown",
          );
        }),
    );

    it.effect(
      "marks a source that verifies with no secret, since everything from it is held",
      () =>
        Effect.gen(function* () {
          const s = yield* open(operatorEnvironment(), {
            sources: operatorSources([
              operatorSource({
                secretSet: false,
                counts: { received: 40, verified: 0, failed: 40, held: 40 },
                heldNow: { count: 100, more: true },
              }),
            ]),
          });

          s.expect(Locator.attr("data-secret", "missing-held")).toHaveText(
            "No secret",
          );
          s.expect(Locator.attr("data-secret", "missing-held")).toHaveAttribute(
            "title",
            "Every webhook fails its check and is held",
          );
          // Said once, in its row: no banner says it again.
          s.expect(Locator.attr("data-slot", "no-secret")).toBeAbsent();
          s.expect(Locator.text("100+")).toExist();
        }),
    );

    it.effect(
      "says a source only reports, and that one with no secret there is delivered anyway",
      () =>
        Effect.gen(function* () {
          const s = yield* open(operatorEnvironment(), {
            sources: operatorSources([
              operatorSource({
                name: "github",
                verify: {
                  scheme: "github",
                  title: "GitHub",
                  pattern: "hmac",
                  mode: "report",
                },
                secretSet: false,
                counts: { received: 9, verified: 0, failed: 9, held: 0 },
              }),
            ]),
          });

          s.expect(Locator.attr("data-slot", "report-mode")).toHaveText(
            "Report",
          );
          s.expect(Locator.attr("data-secret", "missing-delivered")).toHaveText(
            "No secret",
          );
          // Nothing is held under report mode, so no banner says it is.
          s.expect(Locator.attr("data-slot", "no-secret")).toBeAbsent();
        }),
    );

    it.effect(
      "names a pattern written out by the pattern, and says a source that does not verify",
      () =>
        Effect.gen(function* () {
          const s = yield* open(operatorEnvironment(), {
            sources: operatorSources([
              operatorSource({
                name: "billing",
                verify: {
                  scheme: "hmac",
                  title: null,
                  pattern: "hmac",
                  mode: "enforce",
                },
              }),
              operatorSource({
                name: "legacy",
                inRouting: false,
                verify: null,
                secretSet: false,
                counts: { received: 3, verified: 0, failed: 0, held: 0 },
              }),
            ]),
          });

          s.expect(section).toHaveText(/billing.*hmac.*Secret set/);
          s.expect(section).toHaveText(/legacy.*Not in routing.*Not verified/);
          s.expect(Locator.attr("data-slot", "not-in-routing")).toHaveCount(1);
          s.expect(Locator.attr("data-secret", "unused")).toBeAbsent();
        }),
    );

    it.effect("says when there is nothing to show", () =>
      Effect.gen(function* () {
        const s = yield* open(operatorEnvironment(), {
          sources: operatorSources([]),
        });

        s.expect(section).toHaveText(/No sources/);
      }),
    );

    it.effect(
      "keeps the rest of the screen when they cannot be read, and reads them again",
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
          s.keepPending("usage");
          s.loaded("environment", operatorEnvironment());
          s.loaded("deliveries", deliveryPage);
          s.loaded("history", none);
          s.loadFailed(
            "sources",
            new Failure({
              reason: "unreachable",
              message: "The environment could not be reached. Try again.",
            }),
          );

          s.expect(
            HtmlLocator.role("heading", { name: "production" }),
          ).toExist();
          s.expect(section).toHaveText(/could not be reached/);
          s.click(
            HtmlLocator.role("button", { name: "Try again" }),
          ).expectExact(ReadEnvironmentAgain);
          expect(s.pending[0]?.command.invalidates).toEqual([DirectoryTag]);
          s.resolve(ReadEnvironmentAgain, Component.noop);
        }),
    );
  });
});
