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
import { OperatorActivity, OperatorPresence } from "@durablehooks/api/AdminApi";
import { EnvironmentRecord } from "@durablehooks/tenancy/application/TenantDirectory";
import { DateTime, Effect } from "effect";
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
  environment,
  environmentId,
  environmentUsage,
  figure,
  keyId,
  now,
  operatorDelivery,
  operatorEnvironment,
  slug,
  workspace,
  workspaceId,
} from "./fixtures.ts";

const route = (window?: "1h" | "24h" | "7d") =>
  AdminRoute.Environment({
    params: { environmentId },
    search: window === undefined ? {} : { window },
  });

const props = { route: route(), now };

const suspendedAt = DateTime.makeUnsafe("2026-11-27T10:00:00Z");
const suspended = operatorEnvironment({ suspended: true, suspendedAt });

describe("EnvironmentPage", () => {
  it.effect(
    "shows whose it is, its state, its activity, its deliveries and its keys",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        s.keepPending("usage");
        s.loaded("environment", operatorEnvironment());

        s.expect(HtmlLocator.role("heading", { name: "production" })).toExist();
        s.expect(HtmlLocator.role("link", { name: "Acme" })).toHaveCount(2);
        s.expect(Locator.text(slug)).toExist();
        s.expect(Locator.text(environmentId)).toExist();
        s.expect(
          Locator.text("Active: accepting webhooks and sending deliveries"),
        ).toExist();
        s.expect(Locator.text("A machine is listening")).toExist();
        s.expect(Locator.attr("data-slot", "suspended-banner")).toBeAbsent();
        s.expect(HtmlLocator.role("button", { name: "Suspend" })).toExist();
        s.expect(HtmlLocator.role("button", { name: "Resume" })).toBeAbsent();

        // The activity, over the window in the address.
        s.expect(Locator.attr("data-slot", "stat-value")).toHaveCount(5);
        s.expect(Locator.text("1,204")).toExist();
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
        const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        s.keepPending("usage");
        s.loaded("environment", suspended);

        s.expect(Locator.attr("data-slot", "suspended")).toHaveText(
          "Suspended",
        );
        s.expect(Locator.attr("data-slot", "suspended-banner")).toHaveText(
          /Suspended 2h ago, since 27 Nov, 10:00:00 UTC.*refused with 403/,
        );
        s.expect(HtmlLocator.role("button", { name: "Resume" })).toExist();
        s.expect(HtmlLocator.role("button", { name: "Suspend" })).toBeAbsent();
      }),
  );

  it.effect(
    "says a delivery waiting to be retried is retrying, and when it is tried next",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        s.keepPending("usage");
        const { activity } = operatorEnvironment();
        s.loaded(
          "environment",
          operatorEnvironment({
            activity: new OperatorActivity({
              ...activity,
              retried: 3,
              sources: activity.sources.map((source) => ({
                ...source,
                retried: source.source === "stripe" ? 3 : 0,
              })),
            }),
            deliveries: [
              operatorDelivery(5, {
                status: "pending",
                completedAt: null,
                attemptCount: 2,
                lastOutcome: "Responded",
                responseStatus: 503,
                readyAt: DateTime.makeUnsafe("2026-11-27T12:04:00Z"),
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
          }),
        );

        s.expect(Locator.text("Retrying")).toHaveCount(1);
        s.expect(Locator.text(" · next attempt in 4 min")).toExist();
        s.expect(Locator.text("Pending")).toExist();
        s.expect(
          Locator.text("now; 3 attempts retried in the last day"),
        ).toExist();
        s.expect(
          HtmlLocator.role("columnheader", { name: "Retried" }),
        ).toExist();
      }),
  );

  it.effect("goes by the object's answer, not the directory's copy", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      s.keepPending("usage");
      // The directory says suspended; the object, which enforces it, does not.
      s.loaded(
        "environment",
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
        const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        s.keepPending("usage");
        const { activity } = operatorEnvironment();
        s.loaded(
          "environment",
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
            }),
            deliveries: [],
            record: new EnvironmentRecord({
              environment: environment(),
              workspace: null,
              keys: [],
            }),
          }),
        );

        s.expect(Locator.text("No machine is listening")).toExist();
        s.expect(Locator.text("Nothing received")).toExist();
        s.expect(Locator.text("No deliveries yet")).toExist();
        s.expect(Locator.text("No API keys")).toExist();
        s.expect(Locator.text("No attempts made")).toExist();
        s.expect(Locator.text("Its workspace is gone")).toExist();
      }),
  );

  it.effect("says it is loading, gone, or out of reach with a retry", () =>
    Effect.gen(function* () {
      const loading = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      loading.keepPending("usage");
      loading.keepPending("environment");
      loading.expect(Locator.text("Loading…")).toExist();

      const gone = yield* HtmlScene.make(EnvironmentPageNoDeps, props);

      gone.loadFailed(
        "environment",
        new Failure({ reason: "not-found", message: "No such environment." }),
      );
      gone.loadFailed(
        "usage",
        new Failure({ reason: "not-found", message: "No such environment." }),
      );
      gone
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/No such environment.*deleted/);

      // A 503 for the whole view: the object could not be reached.
      const unreachable = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      unreachable.keepPending("usage");
      unreachable.loadFailed(
        "environment",
        new Failure({
          reason: "unreachable",
          message: "The environment could not be reached. Try again.",
        }),
      );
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
        const story = yield* Story.make(EnvironmentPageNoDeps, props);
        story.keepPending("usage");
        story.loaded("environment", operatorEnvironment());
        story.send(EnvironmentPageMessage.ClickedSuspend());
        expect(story.model.asking).toBe("suspend");
        story.expectNone();

        // A reason is required: the log keeps it.
        story.send(EnvironmentPageMessage.SubmittedSuspendForm({}));
        expect(story.model.error).toMatch(/Give a reason/);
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
      const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      s.keepPending("usage");
      s.loaded("environment", operatorEnvironment());
      s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();
      s.click(HtmlLocator.role("button", { name: "Suspend" })).expectNone();

      s.expect(Locator.text("Suspend production?")).toExist();
      s.expect(Locator.attr("data-slot", "consequences")).toHaveText(
        /refused with 403.*Nothing is sent.*can still sign in and read.*retries delivers once it is resumed/,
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
        const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        s.keepPending("usage");
        s.loaded("environment", suspended);
        s.click(HtmlLocator.role("button", { name: "Resume" })).expectNone();
        s.expect(Locator.attr("data-slot", "consequences")).toHaveText(
          /What was pending goes out.*more than an hour old is failed/,
        );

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
        const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        s.keepPending("usage");
        s.loaded("environment", operatorEnvironment());
        s.click(HtmlLocator.role("button", { name: "Delete" })).expectNone();

        const confirm = HtmlLocator.role("button", {
          name: "Delete environment",
        });
        const field = Locator.attr("name", "confirmation");
        s.expect(Locator.text("Delete production for good?")).toExist();
        s.expect(Locator.attr("data-slot", "consequences")).toHaveText(
          /destroyed.*API keys stop working.*answers as one nobody has/,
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
        const story = yield* Story.make(EnvironmentPageNoDeps, props);
        story.keepPending("usage");
        story.loaded("environment", operatorEnvironment());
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
      const story = yield* Story.make(EnvironmentPageNoDeps, props);
      story.keepPending("usage");
      story.loaded("environment", operatorEnvironment());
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
      const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      s.keepPending("usage");
      s.loaded("environment", operatorEnvironment());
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
      const s = yield* HtmlScene.make(EnvironmentPageNoDeps, {
        route: route("7d"),
        now,
      });
      s.keepPending("usage");
      s.loaded("environment", operatorEnvironment());
      s.expect(HtmlLocator.role("link", { name: "7d" })).toHaveAttribute(
        "aria-current",
        "true",
      );
      s.expect(Locator.text("requests in the last week")).toExist();
    }),
  );

  it.effect(
    "shows what it reported over 30 days beside its live activity, and says how they differ",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
        s.loaded("environment", operatorEnvironment());
        s.loaded("usage", environmentUsage());

        const usage = Locator.attr("data-slot", "usage");
        s.expect(usage).toHaveText(
          /Usage.*over the last 30 days, by day.*kept for good.*Activity is read live/,
        );
        s.expect(Locator.inside(usage, figure("Received"))).toHaveText(
          /9,000.*\+50\.0% on the 30 days before/,
        );
        // More failures than before is bad news, in its colour.
        s.expect(
          Locator.inside(
            figure("Failed"),
            Locator.attr("data-direction", "up"),
          ),
        ).toExist();
        s.expect(
          HtmlLocator.role("list", { name: "Deliveries per day" }),
        ).toExist();
        s.expect(
          HtmlLocator.role("listitem", {
            name: "27 Nov: 229 delivered, 60 failed",
          }),
        ).toExist();
        s.expect(Locator.text("48.2 MB of 10 GB")).toExist();
        s.expect(
          HtmlLocator.role("meter", { name: "Storage of production" }),
        ).toHaveAttribute("aria-valuenow", "0.5");
        s.expect(Locator.text("5m ago, 27 Nov, 11:55:00 UTC")).toExist();
        s.expect(Locator.text("Final report")).toBeAbsent();
        // The activity is still the object's, over its own window.
        s.expect(Locator.text("requests in the last day")).toExist();
      }),
  );

  it.effect("says when nothing was reported or measured yet", () =>
    Effect.gen(function* () {
      const never = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
      never.loaded("environment", operatorEnvironment());
      never.loadFailed(
        "usage",
        new Failure({ reason: "not-found", message: "Never heard of it." }),
      );
      never.expect(Locator.text("Nothing reported yet")).toExist();

      const unmeasured = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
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
      s.loadFailed("environment", gone);
      s.loaded(
        "usage",
        environmentUsage({
          finalReportAt: DateTime.makeUnsafe("2026-11-25T08:00:00Z"),
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        /This environment was deleted.*25 Nov, 08:00:00 UTC/,
      );
      s.expect(
        HtmlLocator.role("link", { name: "Open its workspace" }),
      ).toHaveAttribute("href", `/workspaces/${workspaceId}`);
      s.expect(Locator.attr("data-slot", "usage")).toExist();
      s.expect(Locator.text("Final report")).toExist();
      s.expect(HtmlLocator.role("button", { name: "Delete" })).toBeAbsent();

      // Never heard of by either: no such environment, and nothing more.
      const nowhere = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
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
        reading.loadFailed("environment", gone);
        reading.keepPending("usage");
        reading
          .expect(HtmlLocator.role("alert"))
          .toHaveText(/Not in the directory.*usage ledger/);
        reading.expect(Locator.text("No such environment")).toBeAbsent();
        reading
          .expect(Locator.inside(usage, Locator.text("Loading…")))
          .toExist();

        // The ledger could not answer: said in the Usage section, with a
        // retry, never as no such environment.
        const failed = yield* HtmlScene.make(EnvironmentPageNoDeps, props);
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
});
