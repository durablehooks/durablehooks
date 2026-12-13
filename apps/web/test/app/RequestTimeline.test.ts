/**
 * A request's timeline on its page (docs/timeline.md): each state the
 * mockup draws, as a scene (retrying with a countdown, held then released,
 * not routed, failed then replayed with a run drawn as one bar, a
 * machine's delivery), an attempt's detail (a signature described and
 * never its value; what was not recorded), the list a phone shows, and
 * what choosing an attempt or a stage does, as stories.
 */
import { describe, expect } from "bun:test";
import { Timeline, TimelineRequest } from "@durablehooks/api/Timeline";
import { RequestDetail } from "@durablehooks/api/Verdicts";
import type { Lane, Step } from "@durablehooks/delivery/domain/RequestTimeline";
import { it } from "@durablehooks/testing/it";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Component, Query, Router, type View } from "@effect/ui";
import { Dialog, DialogEvents } from "@effect/ui-kit";
import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import {
  CancelDelivery,
  PlanDeliveryReplay,
  PlanReplay,
  ReplayDelivery,
  RequestPageMessage,
  RequestPageNoDeps,
} from "../../src/app/pages/requests/RequestPage.ts";
import { GetTimeline } from "../../src/app/queries/GetTimeline.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import { AppRoute, type TimelineStep } from "../../src/app/routes.ts";
import {
  deliveryId,
  deliveryReplayPlan,
  environmentId,
  now,
  replayPlan,
  requestId,
} from "./fixtures.ts";
import {
  at,
  attemptId,
  billingAnswered,
  billingReplayAnswered,
  billingReplayed,
  billingReplayDue,
  billingReplayedCiFailed,
  billingReplayedTwice,
  billingRetryAnswered,
  cancelled,
  checkedTimeline,
  failedBesideMachineCancelled,
  failedThenReplayed,
  failedToBilling,
  failedToBillingAndCi,
  heldThenReleased,
  machine,
  machineCancelled,
  members,
  retryDue,
  retrying,
  retryingReplayed,
  shopifyRequest,
  timedOut,
  unrouted,
} from "./timelines.ts";
import { checkedRequest, failures, passed, verdict } from "./verdicts.ts";

const ingest = "https://in.acme.test/in/k3x9";
const workspaceId = WorkspaceId.make("ws_1");

const routeTo = (
  search: {
    readonly step?: TimelineStep;
    readonly attempt?: ReturnType<typeof attemptId>;
  } = {},
) =>
  AppRoute.Request({
    params: { environmentId, requestId: requestId(1) },
    search,
  });

const props = (
  search: Parameters<typeof routeTo>[0] = {},
  workspace: WorkspaceId | null = null,
) => ({
  route: routeTo(search),
  now,
  ingest,
  environment: "production",
  local: true,
  freshness: "live" as const,
  workspaceId: workspace,
  layout: "page" as const,
});

/** Inside the timeline drawn on its axis, not the phone's list. */
const onAxis = (locator: Locator.Locator) =>
  Locator.inside(Locator.attr("data-slot", "timeline-axis"), locator);
/** Inside the list a phone shows. */
const onPhone = (locator: Locator.Locator) =>
  Locator.inside(Locator.attr("data-slot", "timeline-list"), locator);
/** A stage's word, on its row of the axis. */
const stageWord = (stage: string) =>
  onAxis(
    Locator.inside(
      Locator.attr("data-stage", stage),
      Locator.attr("data-slot", "stage-state"),
    ),
  );
/** A lane's word, beside its destination on the axis. */
const laneWord = (destination: string) =>
  onAxis(
    Locator.inside(
      Locator.attr("data-lane", destination),
      Locator.attr("data-slot", "stage-state"),
    ),
  );
const attemptCard = Locator.attr("data-slot", "attempt");

/**
 * Where billing's Replay delivery is in a view, as the renderer matches a
 * node with the one drawn before: a keyed element by its tag and key, any
 * other by its tag and place among its siblings. The same path is the same
 * DOM node, patched; another is a node drawn anew, which takes focus with
 * it.
 */
const replayPath = (
  view: View.Node<unknown, unknown>,
): ReadonlyArray<string> | undefined => {
  if (view._tag !== "Element") return undefined;
  if (view.attrs["aria-label"] === "Replay delivery to billing") return [];
  for (const [index, child] of view.children.entries()) {
    const below = replayPath(child);
    if (below !== undefined) {
      const at =
        child._tag === "Element" && child.elementKey !== undefined
          ? `${child.tag}[${child.elementKey}]`
          : `${child._tag === "Element" ? child.tag : child._tag}#${index}`;
      return [at, ...below];
    }
  }
  return undefined;
};

const open = (
  timeline: Timeline,
  options: {
    readonly search?: Parameters<typeof routeTo>[0];
    readonly request?: RequestDetail;
    readonly workspace?: WorkspaceId | null;
  } = {},
) =>
  Effect.tap(
    HtmlScene.make(
      RequestPageNoDeps,
      props(options.search, options.workspace ?? null),
    ),
    (s) =>
      Effect.sync(() => {
        const request = options.request ?? checkedRequest(verdict(passed()));
        s.loaded("request", request).loaded("timeline", timeline);
        // One never verified asks the environment whether it may be
        // replayed; here, it may.
        if (unverified(request)) s.loaded("replayPlan", offered);
      }),
  );

/** A replay plan that refuses nothing, for a request never verified. */
const offered = replayPlan([{ destination: "api-prod" }]);
const unverified = (request: RequestDetail) =>
  request.source !== null &&
  !request.held &&
  request.verification?.status !== "verified";

describe("the timeline's states", () => {
  it.effect(
    "retrying: a row per stage with its word, a lane per delivery, and a countdown to the next attempt",
    () =>
      Effect.gen(function* () {
        const s = yield* open(retrying());
        // Nothing chosen: the last thing that went wrong, billing's second.
        s.loaded("attempt", billingAnswered());

        // One timeline: no strip of stages above it.
        s.expect(Locator.attr("data-slot", "pipeline")).toBeAbsent();
        s.expect(
          onAxis(
            Locator.inside(
              Locator.attr("data-stage", "received"),
              Locator.attr("data-slot", "stage-state"),
            ),
          ),
        ).toBeAbsent();
        s.expect(stageWord("verify")).toHaveText("Verified");
        s.expect(stageWord("route")).toHaveText("Routed");
        // With lanes, each says how it stands, and Deliver is a heading.
        s.expect(stageWord("deliver")).toBeAbsent();
        s.expect(laneWord("api-prod")).toHaveText("Delivered");
        s.expect(laneWord("billing")).toHaveText("Retrying");
        s.expect(laneWord("kai-laptop")).toHaveText("Delivered");
        // The row says the stage's word, and the detail why: a moment on
        // the track is a mark, its words read out and not written beside it.
        s.expect(onAxis(Locator.text("Verified as Stripe"))).toHaveAttribute(
          "class",
          "sr-only",
        );
        s.expect(
          onAxis(Locator.text("Sent to 3 destinations")),
        ).toHaveAttribute("class", "sr-only");
        s.expect(
          onAxis(
            HtmlLocator.role("listitem", {
              name: "billing: Retrying · attempt 3 next",
            }),
          ),
        ).toExist();
        s.expect(
          onAxis(
            HtmlLocator.role("listitem", {
              name: "kai-laptop: Delivered by your machine",
            }),
          ),
        ).toExist();
        s.expect(onAxis(Locator.attr("data-slot", "countdown"))).toHaveText(
          "next attempt in 1 m 12 s",
        );
        s.expect(
          onAxis(Locator.text("waiting for your machine · 4 m 12 s")),
        ).toExist();
        s.expect(onAxis(Locator.text("503 · retry after 30 s"))).toExist();
        // Every attempt is a button named in words, the chosen one pressed.
        s.expect(
          onAxis(
            HtmlLocator.role("button", {
              name: "Attempt 2: 500, 640 milliseconds, after a wait of 30 seconds",
            }),
          ),
        ).toHaveAttribute("aria-pressed", "true");
        s.expect(
          onAxis(
            HtmlLocator.role("button", {
              name: "Attempt 1: 200, 84 milliseconds",
            }),
          ),
        ).toHaveAttribute("aria-pressed", "false");
        s.expect(attemptCard).toHaveText(/Attempt 2 of 2 to billing/);
        s.expect(Locator.text("Live")).toExist();
        // The legend says only what the drawing cannot: time folded, not
        // the next attempt, whose outline says its countdown.
        s.expect(Locator.attr("data-slot", "legend")).toHaveText("Folded time");
      }),
  );

  it.effect(
    "held, then released: both checks on the Verify row, named who checked again",
    () =>
      Effect.gen(function* () {
        const s = yield* open(heldThenReleased(), { workspace: workspaceId });
        s.loaded("members", members);

        s.expect(stageWord("verify")).toHaveText("Verified");
        // Each check a mark, read out in its words.
        s.expect(onAxis(Locator.text("Signature did not match"))).toExist();
        s.expect(
          onAxis(
            Locator.text("Checked again by Sam Rivera · verified, released"),
          ),
        ).toExist();
        // Nothing chosen: what went wrong first, the Verify stage.
        const card = Locator.attr("data-slot", "verification");
        s.expect(card).toExist();
        s.expect(
          onAxis(HtmlLocator.role("button", { name: "Verify: Verified" })),
        ).toHaveAttribute("aria-pressed", "true");
        s.expect(
          Locator.inside(card, Locator.attr("data-check", "arrival")),
        ).toHaveText(/Checked on arrival/);
        s.expect(
          Locator.inside(card, Locator.attr("data-check", "again")),
        ).toHaveText(/Checked again by Sam Rivera/);
      }),
  );

  it.effect(
    "not routed: each stage that did nothing says so in a word, and Route's detail why",
    () =>
      Effect.gen(function* () {
        const s = yield* open(unrouted(), { request: shopifyRequest() });

        s.expect(stageWord("verify")).toHaveText("Not verified");
        s.expect(stageWord("route")).toHaveText("Not routed");
        // No lane: Deliver is a row of its own, and says it was skipped.
        s.expect(stageWord("deliver")).toHaveText("Skipped");
        s.expect(
          onAxis(Locator.attr("data-slot", "nothing-delivered")),
        ).toHaveText(/Skipped/);
        // Why, and what puts it right, are the detail's, once.
        s.expect(onAxis(Locator.text("does not verify"))).toBeAbsent();
        s.expect(
          HtmlLocator.role("link", { name: "See connections" }),
        ).toHaveCount(1);
        // Nothing chosen: Route, which sent it nowhere.
        s.expect(Locator.attr("data-slot", "route")).toHaveText(
          /No connection for shopify/,
        );
      }),
  );

  it.effect(
    "failed, then replayed: a run of timeouts drawn as one bar, the last apart",
    () =>
      Effect.gen(function* () {
        const s = yield* open(failedThenReplayed(), {
          search: { attempt: attemptId(5, 6) },
        });
        s.loaded("attempt", timedOut(6));

        s.expect(
          onAxis(
            HtmlLocator.role("button", {
              name: "Attempts 1 to 5: timed out, each",
            }),
          ),
        ).toExist();
        s.expect(
          onAxis(
            HtmlLocator.role("button", {
              name: "Attempt 6: timed out, 30 seconds, after a wait of 8 hours",
            }),
          ),
        ).toHaveAttribute("aria-pressed", "true");
        s.expect(onAxis(Locator.text("Replayed with an API key"))).toExist();
        s.expect(onAxis(Locator.text("200 · 140 ms"))).toExist();
        s.expect(laneWord("deploys")).toHaveText("Delivered");
        s.expect(Locator.attr("data-slot", "no-response")).toHaveText(
          "Timed out after 30 s",
        );
        // Long waits are folded, which the drawing cannot say alone.
        s.expect(Locator.attr("data-slot", "legend")).toHaveText("Folded time");
      }),
  );

  it.effect("a run's attempt chosen lists the others in it", () =>
    Effect.gen(function* () {
      const s = yield* open(failedThenReplayed(), {
        search: { attempt: attemptId(5, 3) },
      });
      s.loaded("attempt", timedOut(3));
      s.expect(Locator.attr("data-slot", "run")).toHaveText(
        /^5 attempts in this bar/,
      );
      s.expect(
        Locator.inside(
          Locator.attr("data-slot", "run"),
          HtmlLocator.role("button", { name: "Attempt 3" }),
        ),
      ).toHaveAttribute("aria-pressed", "true");
      s.expect(
        onAxis(
          HtmlLocator.role("button", {
            name: "Attempts 1 to 5: timed out, each",
          }),
        ),
      ).toHaveAttribute("aria-pressed", "true");
    }),
  );

  it.effect(
    "beside a list, which has no axis, a run's attempt says nothing of a bar",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, {
          ...props({ attempt: attemptId(5, 3) }),
          layout: "panel" as const,
        });
        s.loaded("request", checkedRequest(verdict(passed())))
          .loaded("timeline", failedThenReplayed())
          .loaded("attempt", timedOut(3));
        s.expect(attemptCard).toExist();
        s.expect(Locator.attr("data-slot", "run")).toBeAbsent();
      }),
  );

  it.effect(
    "a machine's delivery: the wait for it, and one still waiting",
    () =>
      Effect.gen(function* () {
        const s = yield* open(machine(), { request: checkedRequest(null) });
        s.loaded("attempt", billingAnswered());

        s.expect(
          onAxis(
            HtmlLocator.role("listitem", {
              name: "kai-desktop: Waiting for your machine",
            }),
          ),
        ).toExist();
        s.expect(laneWord("kai-desktop")).toHaveText("Waiting");
        // Where it goes is the name's title, not a line under it.
        s.expect(
          onAxis(
            Locator.attr("title", "dh listen · localhost:3000/api/stripe"),
          ),
        ).toExist();
        // Still waiting: as long as it has, up to now.
        s.expect(
          onAxis(Locator.text("waiting for your machine · 6 m")),
        ).toExist();
      }),
  );
});

describe("returning after a replay that delivered", () => {
  // Billing answered 500 until its retries ran out; its handler was fixed
  // and Sam replayed it, and it answered 200. Opened with nothing in the
  // address, the page says where it stands now.
  it.effect(
    "opens on the replay's 200, with what failed and who replayed still on the lane",
    () =>
      Effect.gen(function* () {
        const s = yield* open(billingReplayed(), { workspace: workspaceId });
        s.loaded("members", members).loaded("attempt", billingReplayAnswered());

        s.expect(
          onAxis(
            HtmlLocator.role("button", {
              name: "Attempt 4: 200, 96 milliseconds",
            }),
          ),
        ).toHaveAttribute("aria-pressed", "true");
        s.expect(attemptCard).toHaveAttribute("data-attempt", attemptId(2, 4));
        s.expect(attemptCard).toHaveText(/^Attempt 4 of 4 to billing/);
        s.expect(laneWord("billing")).toHaveText("Delivered");
        // What changed and why, without choosing anything: the failures
        // before it, where they ran out, and who replayed it.
        s.expect(
          onAxis(
            HtmlLocator.role("button", {
              name: /^Attempt 3: 500, 301 milliseconds/,
            }),
          ),
        ).toHaveAttribute("aria-pressed", "false");
        s.expect(onAxis(Locator.text("Replayed by Sam Rivera"))).toExist();
      }),
  );

  it.effect(
    "reads the replay's attempt, and a link to a failure still opens on it",
    () =>
      Effect.gen(function* () {
        const attemptArgs = (story: {
          readonly queryInfo: ReadonlyArray<{
            readonly name: string;
            readonly args: unknown;
          }>;
        }) => story.queryInfo.find((query) => query.name === "attempt")?.args;

        const opened = yield* Story.make(RequestPageNoDeps, props());
        opened
          .loaded("request", checkedRequest(verdict(passed())))
          .loaded("timeline", billingReplayed());
        expect(attemptArgs(opened)).toEqual({
          environmentId,
          deliveryId: deliveryId(2),
          attemptId: attemptId(2, 4),
        });
        opened.loaded("attempt", billingReplayAnswered());

        const linked = yield* Story.make(
          RequestPageNoDeps,
          props({ attempt: attemptId(2, 3) }),
        );
        linked
          .loaded("request", checkedRequest(verdict(passed())))
          .loaded("timeline", billingReplayed());
        expect(attemptArgs(linked)).toEqual({
          environmentId,
          deliveryId: deliveryId(2),
          attemptId: attemptId(2, 3),
        });
        linked.loaded("attempt", billingAnswered());
      }),
  );
});

describe("an attempt's detail", () => {
  it.effect(
    "its response, and what we added, a signature described and never its value",
    () =>
      Effect.gen(function* () {
        const s = yield* open(retrying());
        s.loaded("attempt", billingAnswered());

        s.expect(Locator.attr("data-slot", "response-status")).toHaveText(
          "500 Internal Server Error",
        );
        s.expect(Locator.text("retry-after")).toExist();
        s.expect(Locator.text("Not kept")).toExist();
        s.expect(Locator.attr("data-slot", "response-body")).toHaveText(
          '{"error":"upstream database unavailable"}',
        );
        const signatures = Locator.attr("data-slot", "signature");
        s.expect(signatures).toHaveCount(2);
        s.expect(
          Locator.text("Signed with your destination's secret ending a3f9"),
        ).toExist();
        s.expect(
          Locator.text(
            "Also signed with the previous secret ending c0de (rolling)",
          ),
        ).toExist();
        s.expect(
          Locator.text(
            "Stripe signature made fresh with the source's secret ending 7b21",
          ),
        ).toExist();
        s.expect(Locator.text("x-durablehooks-verified")).toExist();
        s.expect(Locator.text("Forwarded:")).toExist();
        // Named, so a header of the sender's we dropped is told apart.
        s.expect(Locator.attr("data-slot", "forwarded")).toHaveText(
          "content-type, user-agent, accept",
        );
        s.expect(Locator.attr("data-slot", "not-recorded")).toBeAbsent();
        // The way to the Headers tab.
        s.click(HtmlLocator.role("button", { name: "View in Headers" }));
        s.expect(HtmlLocator.role("tabpanel", { name: "Headers 2" })).toExist();
      }),
  );

  it.effect("an attempt from before what it sent was kept says so", () =>
    Effect.gen(function* () {
      const s = yield* open(retrying());
      s.loaded("attempt", billingAnswered(null, false));
      s.expect(Locator.attr("data-slot", "not-recorded")).toHaveCount(2);
      s.expect(Locator.attr("data-slot", "signature")).toBeAbsent();
    }),
  );

  it.effect("replays its delivery, and only says so when that fails", () =>
    Effect.gen(function* () {
      const s = yield* open(retrying());
      s.loaded("attempt", billingAnswered());
      const replay = HtmlLocator.role("button", {
        name: "Replay delivery to billing",
      });
      s.click(replay).expectExact(ReplayDelivery);
      expect(s.pending[0]?.command.args).toEqual({
        environmentId,
        requestId: requestId(1),
        pushed: true,
        deliveryId: deliveryId(2),
        expect: { status: "pending", attemptCount: 2 },
      });
      // Live, the replay's rows are pushed and read through the page's
      // watcher in turn: the command itself restarts no read.
      expect(
        Query.invalidatesEntry(s.pending[0]!.command, GetTimeline, {
          environmentId,
          requestId: requestId(1),
        }),
      ).toBe(false);
      s.expect(replay).toHaveAttribute("data-loading");
      s.resolve(
        ReplayDelivery,
        RequestPageMessage.FailedReplayDelivery({
          deliveryId: deliveryId(2),
          message: "This does not exist in this environment.",
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "This does not exist in this environment.",
      );
    }),
  );
});

describe("replaying from a failed delivery", () => {
  it.effect(
    "the request's Replay and its delivery's are two actions, each named for what it replays",
    () =>
      Effect.gen(function* () {
        const s = yield* open(failedToBilling());
        s.keepPending("attempt");
        s.expect(
          HtmlLocator.role("button", {
            name: "Replay request to all its destinations",
          }),
        ).toHaveCount(1);
        s.expect(
          HtmlLocator.role("button", {
            name: "Replay delivery to billing",
          }),
        ).toHaveCount(1);
      }),
  );

  for (const [where, opened] of [
    ["on its own page", props()],
    [
      "beside Deliveries",
      { ...props(), layout: "panel" as const, delivery: deliveryId(2) },
    ],
  ] as const) {
    it.effect(
      `${where}, the replay's attempt that delivered is drawn in the same card, so focus stays on Replay delivery`,
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(RequestPageNoDeps, opened);
          s.loaded("request", checkedRequest(verdict(passed())))
            .loaded("timeline", failedToBilling())
            .loaded("attempt", billingAnswered());
          s.expect(attemptCard).toHaveText(/Attempt 3 of 3 to billing/);
          const before = replayPath(s.view);
          expect(before).toBeDefined();

          // Replayed and delivered: the new attempt is the one chosen, and
          // the button pressed is the one patched, never drawn anew, which
          // would drop focus to the page and stop a list's J, K and Esc.
          s.loaded("timeline", billingReplayed()).loaded(
            "attempt",
            billingReplayAnswered(),
          );
          s.expect(attemptCard).toHaveText(/Attempt 4 of 4 to billing/);
          expect(replayPath(s.view)).toEqual(before);
        }),
    );
  }
});

/**
 * Where a replay of billing's delivery would go, as the environment
 * answers the question's read: delivered, four attempts, as its lane
 * shows it, unless said.
 */
const billingPlanned = (
  options: Parameters<typeof deliveryReplayPlan>[1] & {
    readonly status?: "pending" | "delivered" | "failed" | "cancelled";
    readonly attemptCount?: number;
  } = {},
) =>
  RequestPageMessage.SucceededPlanDeliveryReplay({
    deliveryId: deliveryId(2),
    plan: deliveryReplayPlan(
      {
        id: deliveryId(2),
        destination: "billing",
        status: options.status ?? "delivered",
        attemptCount: options.attemptCount ?? 4,
      },
      options,
    ),
  });

describe("replaying a delivery already delivered", () => {
  const dialog = HtmlLocator.role("alertdialog");
  const confirm = Locator.inside(
    dialog,
    HtmlLocator.role("button", { name: "Replay to billing" }),
  );
  const replay = HtmlLocator.role("button", {
    name: "Replay delivery to billing",
  });

  for (const [where, opened] of [
    ["on its own page", props()],
    ["beside Requests", { ...props(), layout: "panel" as const }],
    [
      "beside Deliveries",
      { ...props(), layout: "panel" as const, delivery: deliveryId(2) },
    ],
  ] as const) {
    it.effect(
      `${where}, asks first, naming the environment and the destination, and says its handler runs again`,
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(RequestPageNoDeps, opened);
          s.loaded("request", checkedRequest(verdict(passed())))
            .loaded("timeline", billingReplayed())
            .loaded("attempt", billingReplayAnswered());
          s.expect(attemptCard).toHaveText(/Attempt 4 of 4 to billing/);

          // One press sends nothing: a 2xx was answered already. Where it
          // would go is read for the question, which says so meanwhile.
          s.click(replay).expectExact(PlanDeliveryReplay);
          s.expect(
            Locator.inside(dialog, Locator.text("Reading where it goes now…")),
          ).toExist();
          s.expect(confirm).toBeAbsent();
          s.resolve(PlanDeliveryReplay, billingPlanned());
          s.expect(
            Locator.inside(
              dialog,
              Locator.text("Replay the delivery to billing in production?"),
            ),
          ).toExist();
          // Who gets it, by origin only.
          s.expect(
            Locator.inside(dialog, Locator.attr("data-destination", "billing")),
          ).toHaveText(
            /billing\s*https:\/\/billing\.example\.com\s*Delivered: handler runs again/,
          );
          s.expect(
            Locator.inside(
              dialog,
              Locator.text(
                "It was already delivered. Its handler, which succeeded, runs again.",
              ),
            ),
          ).toExist();
          // Cancel, Escape or the close: nothing is sent.
          s.childEmit(
            Dialog,
            "replay-delivery",
            DialogEvents.RequestedClose({ reason: "escape-key" }),
          ).expectNone();
          s.expect(dialog).toBeAbsent();

          s.click(replay).expectExact(PlanDeliveryReplay);
          s.resolve(PlanDeliveryReplay, billingPlanned({ routingVersion: 8 }));
          s.click(confirm).expectExact(ReplayDelivery);
          // Held to what was shown: the delivery, and the routing its
          // recipient was read under.
          expect(s.pending[0]?.command.args).toMatchObject({
            deliveryId: deliveryId(2),
            expect: {
              status: "delivered",
              attemptCount: 4,
              routingVersion: 8,
            },
          });
          s.keepPending(ReplayDelivery);
          s.expect(dialog).toBeAbsent();
          s.expect(replay).toHaveAttribute("data-loading");
          // Pressed again while on its way: neither asked nor sent.
          s.click(replay).expectIgnored();
          s.expect(dialog).toBeAbsent();
          expect(s.pending).toHaveLength(1);
          s.resolve(
            ReplayDelivery,
            RequestPageMessage.SucceededReplayDelivery({
              deliveryId: deliveryId(2),
            }),
          );
        }),
    );
  }

  it.effect(
    "asks too where an old failed attempt of that delivery is the one shown",
    () =>
      Effect.gen(function* () {
        const s = yield* open(billingReplayed(), {
          search: { attempt: attemptId(2, 3) },
        });
        s.loaded("attempt", billingAnswered());
        s.expect(attemptCard).toHaveText(/Attempt 3 of 4 to billing/);
        s.click(replay).expectExact(PlanDeliveryReplay);
        s.resolve(PlanDeliveryReplay, billingPlanned());
        s.expect(dialog).toExist();
        // Sent, the address's choice goes, and the delivery's latest
        // attempt is shown: the replay's outcome.
        s.click(confirm).expectExact(ReplayDelivery, Router.PatchSearch);
        expect(s.pending[1]?.command.args).toMatchObject({
          patch: { attempt: undefined, step: undefined },
          history: "replace",
        });
        s.resolve(Router.PatchSearch, "navigated");
        s.resolve(ReplayDelivery, Component.noop);
      }),
  );

  it.effect(
    "a confirm sends once, of the delivery and request asked about, and Back never asks again",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(RequestPageNoDeps, props());
        story
          .loaded("request", checkedRequest(verdict(passed())))
          .loaded("timeline", billingReplayed())
          .keepPending("attempt");
        const press = RequestPageMessage.ClickedReplayDelivery({
          deliveryId: deliveryId(2),
        });

        story
          .send(press)
          .expectExact(PlanDeliveryReplay)
          .keepPending(PlanDeliveryReplay);
        // Before where it goes is read, a confirm sends nothing: the read
        // is all that is under way.
        story.send(RequestPageMessage.ConfirmedReplayDelivery());
        expect(story.pending).toHaveLength(1);
        expect(story.model.replayDeliveryAsked).toBeNull();
        // The read for the question gone is not a question asked.
        story.resolve(PlanDeliveryReplay, billingPlanned());
        expect(story.model.replayDeliveryAsked).toBeNull();

        story.send(press).expectExact(PlanDeliveryReplay);
        story.resolve(PlanDeliveryReplay, billingPlanned());
        story.send(RequestPageMessage.DismissedReplayDelivery()).expectNone();
        // The question gone, a confirm sends nothing.
        story.send(RequestPageMessage.ConfirmedReplayDelivery()).expectNone();

        story.send(press).resolve(PlanDeliveryReplay, billingPlanned());
        story
          .send(RequestPageMessage.ConfirmedReplayDelivery())
          .expectExact(ReplayDelivery)
          .keepPending(ReplayDelivery);
        story
          .send(RequestPageMessage.ConfirmedReplayDelivery())
          .send(press)
          .send(RequestPageMessage.ConfirmedReplayDelivery());
        expect(story.pending).toHaveLength(1);
        story.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        );
        // Until the timeline shows that replay, a press asks nothing.
        story.send(press).expectNone();
        expect(story.model.replayDeliveryAsked).toBeNull();
        story.loaded("timeline", billingReplayedTwice()).keepPending("attempt");

        // Asked, then Back to the page: the question is not asked again.
        const twice = billingReplayedTwice().lanes.find(
          (lane) => lane.deliveryId === deliveryId(2),
        );
        story
          .send(press)
          .resolve(
            PlanDeliveryReplay,
            billingPlanned({ attemptCount: twice?.attempts ?? 0 }),
          );
        // Asked about as shown: delivered, so a confirm sends that, and
        // the environment refuses it if it is no longer.
        expect(story.model.replayDeliveryAsked).toMatchObject({
          requestId: requestId(1),
          deliveryId: deliveryId(2),
          expect: { status: "delivered" },
        });
        const restore = RequestPageNoDeps.definition.restore;
        if (typeof restore !== "function") {
          throw new Error("RequestPage saves its Model for Back");
        }
        expect(
          restore(
            {
              ...story.model,
              replayingDeliveries: [deliveryId(2)],
              replayedUnread: [{ deliveryId: deliveryId(2), after: null }],
            },
            props(),
          ),
        ).toMatchObject({
          replayDeliveryAsked: null,
          replayingDeliveries: [],
          replayedUnread: [],
        });

        // Asked of one request, a confirm once another is shown sends
        // nothing.
        story.props({
          ...props(),
          route: AppRoute.Request({
            params: { environmentId, requestId: requestId(2) },
          }),
        });
        story
          .keepPending("request")
          .keepPending("timeline")
          .send(RequestPageMessage.ConfirmedReplayDelivery())
          .expectNone();
        expect(story.model.replayDeliveryAsked).toBeNull();
      }),
  );

  it.effect(
    "a failed delivery's replay is still one press, and the filled button",
    () =>
      Effect.gen(function* () {
        const s = yield* open(failedToBilling());
        s.loaded("attempt", billingAnswered());
        s.click(replay).expectExact(ReplayDelivery);
        s.expect(dialog).toBeAbsent();
        // Sent at once, it is held to the address its last attempt went
        // to: no routing version, since no recipient was shown.
        expect(s.pending[0]?.command.args).toMatchObject({
          expect: { status: "failed", attemptCount: 3 },
        });
        expect(s.pending[0]?.command.args).not.toHaveProperty(
          "expect.routingVersion",
        );
        s.resolve(ReplayDelivery, Component.noop);
      }),
  );

  it.effect(
    "a failed delivery whose destination now points elsewhere sends nothing at once: the question says another handler gets it, and a confirm is held to what it showed",
    () =>
      Effect.gen(function* () {
        const s = yield* open(failedToBilling());
        s.loaded("attempt", billingAnswered());
        s.click(replay).expectExact(ReplayDelivery);
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.AddressChangedReplayDelivery({
            deliveryId: deliveryId(2),
            shown: { status: "failed", attemptCount: 3 },
          }),
        );
        s.expectExact(PlanDeliveryReplay);
        s.resolve(
          PlanDeliveryReplay,
          billingPlanned({
            status: "failed",
            attemptCount: 3,
            addressChanged: true,
            routingVersion: 9,
          }),
        );
        s.expect(
          Locator.inside(
            dialog,
            Locator.text(
              "billing points to a different address than its last attempt.",
            ),
          ),
        ).toExist();
        s.expect(
          Locator.inside(dialog, Locator.attr("data-slot", "address-changed")),
        ).toHaveText(
          "Address changed since its last attempt: the replay goes to the new one",
        );
        // The replay is not under way while it is asked about.
        s.expect(replay).toHaveAttribute("data-loading", false);
        s.click(
          Locator.inside(
            dialog,
            HtmlLocator.role("button", { name: "Replay to billing" }),
          ),
        ).expectExact(ReplayDelivery);
        expect(s.pending[0]?.command.args).toMatchObject({
          expect: { status: "failed", attemptCount: 3, routingVersion: 9 },
        });
        s.resolve(ReplayDelivery, Component.noop);
      }),
  );

  it.effect(
    "a delivery the environment would refuse, its destination moved to dh listen, is said so with only Close, naming no address",
    () =>
      Effect.gen(function* () {
        const s = yield* open(billingReplayed());
        s.loaded("attempt", billingReplayAnswered());
        s.click(replay).expectExact(PlanDeliveryReplay);
        s.resolve(
          PlanDeliveryReplay,
          billingPlanned({ refusal: "moved", via: "dispatch" }),
        );
        s.expect(
          Locator.inside(
            dialog,
            Locator.text(
              "Not replayed: billing now goes through dh listen, but the delivery to it was sent directly and would go to its old address. Switch billing back to direct delivery to replay it, or send a new event.",
            ),
          ),
        ).toExist();
        s.expect(confirm).toBeAbsent();
        s.expect(
          Locator.inside(dialog, HtmlLocator.role("button", { name: "Close" })),
        ).toExist();
        s.expectNone();
      }),
  );

  it.effect(
    "a delivery that changed between the press and the read is not asked about: why is said once, and a press on another clears it",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(RequestPageNoDeps, props());
        story
          .loaded("request", checkedRequest(verdict(passed())))
          .loaded("timeline", billingReplayed())
          .keepPending("attempt");
        story
          .send(
            RequestPageMessage.ClickedReplayDelivery({
              deliveryId: deliveryId(2),
            }),
          )
          .resolve(PlanDeliveryReplay, billingPlanned({ attemptCount: 5 }));
        expect(story.model.replayDeliveryAsked).toBeNull();
        expect(story.model.deliveryError).toEqual({
          deliveryId: deliveryId(2),
          message:
            "Nothing was sent: the delivery changed since you looked. Review it, then replay again.",
        });
        // Replay request asked next: the delivery's refusal goes, so two
        // stale messages are never stacked.
        story.send(RequestPageMessage.ClickedReplayRequest()).resolve(
          PlanReplay,
          RequestPageMessage.FailedPlanReplay({
            requestId: requestId(1),
            message: "Offline",
          }),
        );
        expect(story.model.deliveryError).toBeNull();
      }),
  );

  it.effect(
    "a machine's delivery given up with no attempt drawn is confirmed with the attempt the environment counts",
    () =>
      Effect.gen(function* () {
        const counted = failedToBilling();
        const s = yield* open(
          new Timeline({
            ...counted,
            lanes: counted.lanes.map((lane) =>
              lane.deliveryId === deliveryId(2)
                ? { ...lane, attemptCount: 4 }
                : lane,
            ),
          }),
        );
        s.loaded("attempt", billingAnswered());
        s.click(replay).expectExact(ReplayDelivery);
        expect(s.pending[0]?.command.args).toMatchObject({
          expect: { status: "failed", attemptCount: 4 },
        });
        s.resolve(ReplayDelivery, Component.noop);
      }),
  );
});

describe("replaying one of two failed deliveries", () => {
  const replayBilling = HtmlLocator.role("button", {
    name: "Replay delivery to billing",
  });

  for (const [where, opened] of [
    ["on its own page", props()],
    ["beside Requests", { ...props(), layout: "panel" as const }],
  ] as const) {
    it.effect(
      `${where}, billing's 200 stays shown, in the same card, until something else is chosen`,
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(RequestPageNoDeps, opened);
          s.loaded("request", checkedRequest(verdict(passed())))
            .loaded("timeline", failedToBillingAndCi())
            .loaded("attempt", billingAnswered());
          s.expect(attemptCard).toHaveText(/Attempt 3 of 3 to billing/);
          const before = replayPath(s.view);
          expect(before).toBeDefined();

          s.click(replayBilling).expectExact(ReplayDelivery);
          s.resolve(
            ReplayDelivery,
            RequestPageMessage.SucceededReplayDelivery({
              deliveryId: deliveryId(2),
            }),
          );
          // Delivered: ci's failure is now the first thing wrong, but the
          // replay pressed is what stays shown, its button patched in
          // place, so focus and a list's J, K and Esc stay.
          s.loaded("timeline", billingReplayedCiFailed()).loaded(
            "attempt",
            billingReplayAnswered(),
          );
          s.expect(attemptCard).toHaveText(/Attempt 4 of 4 to billing/);
          expect(replayPath(s.view)).toEqual(before);
        }),
    );
  }

  it.effect(
    "answered before the timeline is read again, a second press sends nothing until it shows the replay, then asks",
    () =>
      Effect.gen(function* () {
        // Live: the replay's rows are pushed and read in turn, so its
        // answer can come while the timeline read still shows the 503.
        const s = yield* open(failedToBillingAndCi());
        s.loaded("attempt", billingAnswered());
        s.click(replayBilling).expectExact(ReplayDelivery);
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        );
        s.expect(attemptCard).toHaveText(/Attempt 3 of 3 to billing/);
        s.expect(replayBilling).toHaveAttribute("data-loading");
        // The failure still shown is not what the delivery is now: a
        // press sends nothing, and asks nothing.
        s.click(replayBilling).expectIgnored();
        expect(s.pending).toHaveLength(0);
        s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();

        // A read from before the replay changes nothing.
        s.loaded("timeline", failedToBillingAndCi());
        s.expect(replayBilling).toHaveAttribute("data-loading");
        s.click(replayBilling).expectIgnored();

        // Nor one of the replay with its attempt still due: pending, as
        // it would be just before that attempt delivers it.
        s.loaded("timeline", billingReplayDue());
        s.expect(replayBilling).toHaveAttribute("data-loading");
        s.click(replayBilling).expectIgnored();
        expect(s.pending).toHaveLength(0);

        // Read with the replay, delivered: another asks first.
        s.loaded("timeline", billingReplayedCiFailed()).loaded(
          "attempt",
          billingReplayAnswered(),
        );
        s.expect(attemptCard).toHaveText(/Attempt 4 of 4 to billing/);
        s.expect(replayBilling).toHaveAttribute("data-loading", false);
        // Delivered, it asks: where it would go is read for the question.
        s.click(replayBilling).expectExact(PlanDeliveryReplay);
        s.expect(HtmlLocator.role("alertdialog")).toExist();
        s.resolve(
          PlanDeliveryReplay,
          RequestPageMessage.FailedPlanDeliveryReplay({
            deliveryId: deliveryId(2),
            message: "Durablehooks could not be reached. Try again.",
          }),
        );
      }),
  );

  it.effect(
    "not Live, its answer waits for the timeline read again, so a second press asks",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, {
          ...props(),
          freshness: "polling" as const,
        });
        s.loaded("request", checkedRequest(verdict(passed())))
          .loaded("timeline", failedToBillingAndCi())
          .loaded("attempt", billingAnswered());
        s.click(replayBilling).expectExact(ReplayDelivery);
        const sent = s.pending[0]!.command;
        expect(
          Query.invalidatesEntry(sent, GetTimeline, {
            environmentId,
            requestId: requestId(1),
          }),
        ).toBe(true);
        // Its answer waits for the read it invalidated, and lands with it.
        expect(sent.afterRefetch).toBeDefined();
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        );
        s.expect(replayBilling).toHaveAttribute("data-loading");
        s.loaded("timeline", billingReplayedCiFailed()).loaded(
          "attempt",
          billingReplayAnswered(),
        );
        s.expect(attemptCard).toHaveText(/Attempt 4 of 4 to billing/);
        s.expect(replayBilling).toHaveAttribute("data-loading", false);
        // Delivered, it asks: where it would go is read for the question.
        s.click(replayBilling).expectExact(PlanDeliveryReplay);
        s.expect(HtmlLocator.role("alertdialog")).toExist();
        s.resolve(
          PlanDeliveryReplay,
          RequestPageMessage.FailedPlanDeliveryReplay({
            deliveryId: deliveryId(2),
            message: "Durablehooks could not be reached. Try again.",
          }),
        );
      }),
  );

  it.effect(
    "a timeline that fails to be read again shows why, and the replay once it is read",
    () =>
      Effect.gen(function* () {
        const s = yield* open(failedToBillingAndCi());
        s.loaded("attempt", billingAnswered());
        s.click(replayBilling).expectExact(ReplayDelivery);
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        );
        s.loadFailed(
          "timeline",
          new Failure({ reason: "unreachable", message: "Nothing answered." }),
        );
        s.expect(replayBilling).toBeAbsent();
        s.loaded("timeline", billingReplayedCiFailed()).loaded(
          "attempt",
          billingReplayAnswered(),
        );
        s.expect(replayBilling).toHaveAttribute("data-loading", false);
      }),
  );

  it.effect(
    "a retry replayed before it is due is held while the read says the retry, then a delivered one asks",
    () =>
      Effect.gen(function* () {
        // The replay brings the retry forward and its attempt delivers it,
        // while the read still says the 500 and the countdown.
        const s = yield* open(retrying());
        s.loaded("attempt", billingAnswered());
        s.click(replayBilling).expectExact(ReplayDelivery);
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        );
        s.expect(replayBilling).toHaveAttribute("data-loading");
        s.click(replayBilling).expectIgnored();
        expect(s.pending).toHaveLength(0);

        // A read from before the replay changes nothing, nor one of the
        // replay with its attempt still due.
        s.loaded("timeline", retrying());
        s.click(replayBilling).expectIgnored();
        s.loaded("timeline", retryingReplayed());
        s.expect(replayBilling).toHaveAttribute("data-loading");
        s.click(replayBilling).expectIgnored();
        expect(s.pending).toHaveLength(0);

        // Read with its attempt, delivered: another asks first.
        s.loaded("timeline", retryingReplayed(204)).loaded(
          "attempt",
          billingRetryAnswered(204),
        );
        s.expect(attemptCard).toHaveText(/Attempt 3 of 3 to billing/);
        s.expect(replayBilling).toHaveAttribute("data-loading", false);
        // Delivered, it asks: where it would go is read for the question.
        s.click(replayBilling).expectExact(PlanDeliveryReplay);
        s.expect(HtmlLocator.role("alertdialog")).toExist();
        s.resolve(
          PlanDeliveryReplay,
          RequestPageMessage.FailedPlanDeliveryReplay({
            deliveryId: deliveryId(2),
            message: "Durablehooks could not be reached. Try again.",
          }),
        );
      }),
  );

  it.effect(
    "a retry replayed early that fails again is pressable again once read, and one press sends once",
    () =>
      Effect.gen(function* () {
        const s = yield* open(retrying());
        s.loaded("attempt", billingAnswered());
        s.click(replayBilling).expectExact(ReplayDelivery);
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        );
        s.loaded("timeline", retryingReplayed(503)).loaded(
          "attempt",
          billingRetryAnswered(503),
        );
        s.expect(replayBilling).toHaveAttribute("data-loading", false);
        s.click(replayBilling).expectExact(ReplayDelivery);
        expect(s.pending).toHaveLength(1);
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        );
        // Held again, by the read it was sent from.
        s.expect(replayBilling).toHaveAttribute("data-loading");
        s.click(replayBilling).expectIgnored();
        expect(s.pending).toHaveLength(0);
      }),
  );

  it.effect(
    "a replay of a retry already due, which stores nothing, is held until a read shows its attempt",
    () =>
      Effect.gen(function* () {
        // Owed, or being sent: no replay is stored to wait for, and the
        // attempt it was owed may deliver it.
        const s = yield* open(retryDue());
        s.loaded("attempt", billingAnswered());
        s.click(replayBilling).expectExact(ReplayDelivery);
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        );
        s.loaded("timeline", retryDue());
        s.expect(replayBilling).toHaveAttribute("data-loading");
        s.click(replayBilling).expectIgnored();
        expect(s.pending).toHaveLength(0);

        // Its attempt, with no replay on the lane, is enough.
        s.loaded("timeline", retryDue(204)).loaded(
          "attempt",
          billingRetryAnswered(204),
        );
        s.expect(replayBilling).toHaveAttribute("data-loading", false);
        // Delivered, it asks: where it would go is read for the question.
        s.click(replayBilling).expectExact(PlanDeliveryReplay);
        s.expect(HtmlLocator.role("alertdialog")).toExist();
        s.resolve(
          PlanDeliveryReplay,
          RequestPageMessage.FailedPlanDeliveryReplay({
            deliveryId: deliveryId(2),
            message: "Durablehooks could not be reached. Try again.",
          }),
        );
      }),
  );

  it.effect(
    "a replay of a pending delivery is let go once it waits on a pause or a machine, a replay of its retry only once that shows",
    () =>
      Effect.gen(function* () {
        const pausedFrom = (timeline: Timeline, replayed: boolean) =>
          withBilling(timeline, (lane) => ({
            ...lane,
            steps: [
              ...lane.steps.filter((step) => step._tag !== "Next"),
              ...(replayed
                ? [{ _tag: "Replayed" as const, at: now, by: null }]
                : []),
              { _tag: "Waited", reason: "paused", from: now, to: null },
            ],
          }));
        const machineFrom = (from: DateTime.Utc) =>
          withBilling(retrying(), (lane) => ({
            ...lane,
            via: "listen" as const,
            steps: [
              ...lane.steps.slice(0, 3),
              { _tag: "Waited", reason: "machine", from, to: null },
            ],
          }));
        const press = RequestPageMessage.ClickedReplayDelivery({
          deliveryId: deliveryId(2),
        });
        const replayedOn = (timeline: Timeline) =>
          Effect.gen(function* () {
            const story = yield* Story.make(RequestPageNoDeps, props());
            story
              .loaded("request", checkedRequest(verdict(passed())))
              .loaded("timeline", timeline)
              .keepPending("attempt");
            story.send(press).expectExact(ReplayDelivery);
            story.resolve(
              ReplayDelivery,
              RequestPageMessage.SucceededReplayDelivery({
                deliveryId: deliveryId(2),
              }),
            );
            return story;
          });

        // Due, it stores nothing: a pause or a machine, which may last an
        // hour, is all there is to wait for.
        const due = yield* replayedOn(retryDue());
        due.loaded("timeline", pausedFrom(retryDue(), false));
        expect(due.model.replayedUnread).toEqual([]);
        const machineDue = yield* replayedOn(machineFrom(at(5 * 60_000)));
        expect(machineDue.model.replayedUnread).toEqual([]);

        // Its retry still to come, the replay reopens it: a machine's wait
        // from before is the retry's, and held, until the replay shows.
        const machineLater = yield* replayedOn(machineFrom(at(8 * 60_000)));
        expect(machineLater.model.replayedUnread).toHaveLength(1);
        machineLater.send(press).expectNone();
        const early = yield* replayedOn(retrying());
        early.loaded("timeline", pausedFrom(retrying(), false));
        expect(early.model.replayedUnread).toHaveLength(1);
        early.loaded("timeline", pausedFrom(retrying(), true));
        expect(early.model.replayedUnread).toEqual([]);
      }),
  );

  it.effect(
    "a refused replay of a pending delivery is pressable again at once",
    () =>
      Effect.gen(function* () {
        const s = yield* open(retrying());
        s.loaded("attempt", billingAnswered());
        s.click(replayBilling).expectExact(ReplayDelivery);
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.FailedReplayDelivery({
            deliveryId: deliveryId(2),
            message: "Nothing answered.",
          }),
        );
        s.expect(replayBilling).toHaveAttribute("data-loading", false);
        s.click(replayBilling).expectExact(ReplayDelivery);
        s.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        );
      }),
  );

  it.effect("choosing another attempt after it is honoured", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(RequestPageNoDeps, {
        ...props(),
        layout: "panel" as const,
      });
      story
        .loaded("request", checkedRequest(verdict(passed())))
        .loaded("timeline", failedToBillingAndCi())
        .keepPending("attempt");
      story
        .send(
          RequestPageMessage.ClickedReplayDelivery({
            deliveryId: deliveryId(2),
          }),
        )
        .expectExact(ReplayDelivery);
      story.resolve(
        ReplayDelivery,
        RequestPageMessage.SucceededReplayDelivery({
          deliveryId: deliveryId(2),
        }),
      );
      story
        .loaded("timeline", billingReplayedCiFailed())
        .keepPending("attempt");
      expect(
        story.queryInfo.find((query) => query.name === "attempt")?.args,
      ).toMatchObject({ attemptId: attemptId(2, 4) });
      story
        .send(RequestPageMessage.ChoseAttempt({ attemptId: attemptId(4, 2) }))
        .expectNone();
      expect(story.model.followed).toBeNull();
      expect(
        story.queryInfo.find((query) => query.name === "attempt")?.args,
      ).toMatchObject({ attemptId: attemptId(4, 2) });
      story.keepPending("attempt");
    }),
  );
});

describe("cancelling a delivery", () => {
  const cancel = HtmlLocator.role("button", {
    name: "Cancel the delivery to billing",
  });

  it.effect(
    "a pending delivery's attempt offers Cancel delivery, asked first, and says why it was refused",
    () =>
      Effect.gen(function* () {
        const s = yield* open(retrying());
        s.loaded("attempt", billingAnswered());
        s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();

        s.click(cancel).expectNone();
        s.expect(Locator.text("Cancel the delivery to billing?")).toExist();
        s.expect(
          Locator.text("It is not attempted again unless you replay it."),
        ).toExist();

        s.click(
          HtmlLocator.role("button", { name: "Cancel delivery" }),
        ).expectExact(CancelDelivery);
        expect(s.pending[0]?.command.args).toEqual({
          environmentId,
          requestId: requestId(1),
          pushed: true,
          deliveryId: deliveryId(2),
        });
        // Live, the cancel's row is pushed and read in turn.
        expect(
          Query.invalidatesEntry(s.pending[0]!.command, GetTimeline, {
            environmentId,
            requestId: requestId(1),
          }),
        ).toBe(false);
        s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();
        s.expect(cancel).toHaveAttribute("data-loading");
        s.resolve(
          CancelDelivery,
          RequestPageMessage.FailedCancelDelivery({
            deliveryId: deliveryId(2),
            message: "This delivery is being sent. Try again in a moment.",
          }),
        );
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "This delivery is being sent. Try again in a moment.",
        );
      }),
  );

  it.effect("keeping it sends nothing", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(RequestPageNoDeps, props());
      story
        .loaded("request", checkedRequest(verdict(passed())))
        .loaded("timeline", retrying())
        .loaded("attempt", billingAnswered());
      story
        .send(
          RequestPageMessage.ClickedCancelDelivery({
            deliveryId: deliveryId(2),
          }),
        )
        .expectNone();
      expect(story.model.cancelling).toBe(deliveryId(2));
      story.send(RequestPageMessage.DismissedCancelDelivery()).expectNone();
      expect(story.model.cancelling).toBeNull();
      story.send(RequestPageMessage.ConfirmedCancelDelivery()).expectNone();
    }),
  );

  it.effect("a settled delivery's attempt offers Replay alone", () =>
    Effect.gen(function* () {
      const s = yield* open(cancelled(), {
        search: { attempt: attemptId(2, 2) },
      });
      s.loaded("attempt", billingAnswered());
      s.expect(
        HtmlLocator.role("button", { name: "Replay delivery to billing" }),
      ).toExist();
      s.expect(Locator.attr("data-slot", "cancel-delivery")).toBeAbsent();
    }),
  );

  it.effect(
    "a cancelled lane says Cancelled, and who cancelled it where it ended",
    () =>
      Effect.gen(function* () {
        const s = yield* open(cancelled(), { workspace: workspaceId });
        s.loaded("members", members).loaded("attempt", billingAnswered());
        s.expect(laneWord("billing")).toHaveText("Cancelled");
        s.expect(laneWord("api-prod")).toHaveText("Delivered");
        s.expect(onAxis(Locator.attr("data-lane", "billing"))).toHaveAttribute(
          "data-state",
          "idle",
        );
        s.expect(onAxis(Locator.attr("data-slot", "cancelled"))).toHaveText(
          "Cancelled by Sam Rivera",
        );
        s.expect(onPhone(Locator.attr("data-slot", "cancelled"))).toHaveText(
          "Cancelled by Sam Rivera",
        );
        // Nothing is next: no countdown.
        s.expect(Locator.attr("data-slot", "countdown")).toBeAbsent();
      }),
  );

  it.effect(
    "a delivery never attempted is cancelled from where it was routed, and replayed from its lane",
    () =>
      Effect.gen(function* () {
        const waiting = yield* open(machine(), { search: { step: "route" } });
        waiting
          .click(
            HtmlLocator.role("button", {
              name: "Cancel the delivery to kai-desktop",
            }),
          )
          .expectNone();
        waiting
          .expect(Locator.text("Cancel the delivery to kai-desktop?"))
          .toExist();

        const s = yield* open(machineCancelled());
        s.expect(laneWord("kai-desktop")).toHaveText("Cancelled");
        s.click(
          onAxis(
            HtmlLocator.role("button", {
              name: "Replay delivery to kai-desktop",
            }),
          ),
        ).expectExact(ReplayDelivery, HtmlCommand.Focus);
        s.resolve(HtmlCommand.Focus, { found: true });
        s.resolve(ReplayDelivery, Component.noop);
      }),
  );
});

/** `timeline` with billing's lane (the second) as `change` makes it. */
const withBilling = (
  timeline: Timeline,
  change: (lane: Lane) => Lane,
): Timeline =>
  new Timeline({
    ...timeline,
    lanes: timeline.lanes.map((lane, index) =>
      index === 1 ? change(lane) : lane,
    ),
  });

/** Billing's first attempt from before its URL was kept, then moved. */
const movedAfterAnOldAttempt = (moved: boolean) =>
  withBilling(retrying(), (lane) => {
    const [first, ...rest] = lane.steps;
    if (first?._tag !== "Attempt") throw new Error("no attempt");
    const retarget: ReadonlyArray<Step> = moved
      ? [
          {
            _tag: "Retargeted",
            at: at(10_000),
            url: "https://new.acme.io/hooks",
          },
        ]
      : [];
    return {
      ...lane,
      url: moved ? "https://new.acme.io/hooks" : lane.url,
      steps: [{ ...first, url: null }, ...retarget, ...rest],
    };
  });

describe("where an attempt went", () => {
  it.effect(
    "one from before its URL was kept, moved since: not recorded, never the new address",
    () =>
      Effect.gen(function* () {
        const s = yield* open(movedAfterAnOldAttempt(true), {
          search: { attempt: attemptId(2, 1) },
        });
        s.loaded("attempt", billingAnswered());
        s.expect(
          Locator.inside(
            attemptCard,
            Locator.attr("data-slot", "not-recorded"),
          ),
        ).toHaveCount(1);
        s.expect(
          Locator.inside(
            attemptCard,
            Locator.text("https://new.acme.io/hooks"),
          ),
        ).toBeAbsent();
      }),
  );

  it.effect(
    "one from before its URL was kept, never moved: its lane's address",
    () =>
      Effect.gen(function* () {
        const s = yield* open(movedAfterAnOldAttempt(false), {
          search: { attempt: attemptId(2, 1) },
        });
        s.loaded("attempt", billingAnswered());
        s.expect(
          Locator.inside(
            attemptCard,
            Locator.text("https://billing.acme.io/hooks"),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            attemptCard,
            Locator.attr("data-slot", "not-recorded"),
          ),
        ).toBeAbsent();
      }),
  );

  it.effect(
    "another attempt chosen shows it loading, never the last one's answer",
    () =>
      Effect.gen(function* () {
        const s = yield* open(retrying());
        s.loaded("attempt", billingAnswered());
        s.expect(Locator.attr("data-slot", "response-status")).toHaveText(
          "500 Internal Server Error",
        );
        s.props(props({ attempt: attemptId(1, 1) }));
        s.expect(attemptCard).toHaveText(/Attempt 1 of 1 to api-prod/);
        s.expect(Locator.attr("data-slot", "response-status")).toBeAbsent();
        s.keepPending("attempt");
      }),
  );
});

describe("opened beside Deliveries, from one delivery's row", () => {
  const fromRow = (delivery: ReturnType<typeof deliveryId>) => ({
    ...props(),
    layout: "panel" as const,
    delivery,
  });

  it.effect(
    "opens on that delivery's last attempt, and its own page on the same",
    () =>
      Effect.gen(function* () {
        // api-prod was delivered beside billing's failure: its row shows
        // api-prod, and Replay delivery names api-prod, not billing.
        const s = yield* HtmlScene.make(
          RequestPageNoDeps,
          fromRow(deliveryId(1)),
        );
        s.loaded("request", checkedRequest(verdict(passed())))
          .loaded("timeline", failedToBilling())
          .loaded("attempt", billingAnswered());
        s.expect(attemptCard).toHaveText(/Attempt 1 of 1 to api-prod/);
        s.expect(
          HtmlLocator.role("button", { name: "Replay delivery to api-prod" }),
        ).toExist();
        s.expect(
          HtmlLocator.role("button", { name: "Replay delivery to billing" }),
        ).toBeAbsent();
        s.expect(
          HtmlLocator.role("link", { name: "Open on its own page" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests/${requestId(1)}?attempt=${attemptId(1, 1)}`,
        );

        const failed = yield* HtmlScene.make(
          RequestPageNoDeps,
          fromRow(deliveryId(2)),
        );
        failed
          .loaded("request", checkedRequest(verdict(passed())))
          .loaded("timeline", failedToBilling())
          .loaded("attempt", billingAnswered());
        failed.expect(attemptCard).toHaveText(/Attempt 3 of 3 to billing/);
        failed
          .expect(
            HtmlLocator.role("button", { name: "Replay delivery to billing" }),
          )
          .toExist();
      }),
  );

  it.effect(
    "one never attempted opens on Route, where it is named, never on another destination's failure",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          RequestPageNoDeps,
          fromRow(deliveryId(6)),
        );
        s.loaded("request", checkedRequest(verdict(passed()))).loaded(
          "timeline",
          failedBesideMachineCancelled(),
        );
        s.expect(attemptCard).toBeAbsent();
        s.expect(Locator.attr("data-slot", "route")).toHaveText(/kai-desktop/);
        s.expect(
          HtmlLocator.role("link", { name: "Open on its own page" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests/${requestId(1)}?step=route`,
        );
      }),
  );
});

describe("the Route stage's detail", () => {
  const route = Locator.attr("data-slot", "route");

  it.effect(
    "a destination moved since says where it went as it arrived, as recorded",
    () =>
      Effect.gen(function* () {
        const moved = withBilling(retrying(), (lane) => {
          const [first, ...rest] = lane.steps;
          return {
            ...lane,
            url: "https://new.acme.io/hooks",
            steps: [
              ...(first === undefined ? [] : [first]),
              {
                _tag: "Retargeted",
                at: at(10_000),
                url: "https://new.acme.io/hooks",
              },
              ...rest,
            ],
          };
        });
        const s = yield* open(moved, { search: { step: "route" } });
        s.expect(
          Locator.inside(route, Locator.attr("data-lane", "billing")),
        ).toBeAbsent();
        s.expect(route).toHaveText(/billinghttps:\/\/billing\.acme\.io\/hooks/);
        s.expect(
          Locator.inside(route, Locator.text("https://new.acme.io/hooks")),
        ).toBeAbsent();
      }),
  );

  it.effect(
    "moved before anything recorded where it went: said as where it is sent now",
    () =>
      Effect.gen(function* () {
        const moved = withBilling(retrying(), (lane) => ({
          ...lane,
          url: "https://new.acme.io/hooks",
          steps: [
            {
              _tag: "Retargeted",
              at: at(10),
              url: "https://new.acme.io/hooks",
            },
            ...lane.steps,
          ],
        }));
        const s = yield* open(moved, { search: { step: "route" } });
        s.expect(route).toHaveText(
          /billingnow sent tohttps:\/\/new\.acme\.io\/hooks/,
        );
      }),
  );

  it.effect(
    "a path that names no source is told to send a new webhook, not to replay",
    () =>
      Effect.gen(function* () {
        const shown = unrouted();
        const timeline = new Timeline({
          ...shown,
          request: new TimelineRequest({
            ...shown.request,
            path: "/",
            source: null,
          }),
        });
        const s = yield* open(timeline, {
          request: new RequestDetail({
            ...shopifyRequest(),
            path: "/",
            source: null,
          }),
        });
        s.expect(route).toHaveText(
          /Send it to a path that names a connected source/,
        );
        s.expect(
          Locator.inside(route, Locator.text("replay this request")),
        ).toBeAbsent();
      }),
  );

  it.effect(
    "a named source routed nowhere is told to connect it and replay",
    () =>
      Effect.gen(function* () {
        const s = yield* open(unrouted(), { request: shopifyRequest() });
        s.expect(route).toHaveText(/Connect shopify, then replay this request/);
      }),
  );
});

describe("the Verify stage's detail", () => {
  it.effect(
    "released because its source no longer verifies: no verdict now, every check it had",
    () =>
      Effect.gen(function* () {
        const shown = checkedTimeline(verdict(failures.NoMatch));
        const timeline = new Timeline({
          ...shown,
          stages: shown.stages.map((stage) =>
            stage._tag === "Verify"
              ? {
                  ...stage,
                  state: "done" as const,
                  checks: [
                    ...stage.checks,
                    {
                      at: at(60_000),
                      kind: "again" as const,
                      verification: null,
                      outcome: "released" as const,
                      by: null,
                    },
                  ],
                }
              : stage,
          ),
        });
        const s = yield* open(timeline, {
          request: checkedRequest(null),
          search: { step: "verify" },
        });
        const checks = Locator.attr("data-slot", "checks");
        s.expect(
          Locator.inside(checks, Locator.attr("data-check", "arrival")),
        ).toHaveText(/Checked on arrival/);
        s.expect(
          Locator.inside(checks, Locator.attr("data-check", "again")),
        ).toHaveText(/Released unchecked/);
        s.expect(Locator.attr("data-slot", "not-verified-detail")).toBeAbsent();
      }),
  );

  it.effect("never checked: not verified, and the way to set it up", () =>
    Effect.gen(function* () {
      const s = yield* open(unrouted(), {
        request: shopifyRequest(),
        search: { step: "verify" },
      });
      s.expect(Locator.attr("data-slot", "not-verified-detail")).toHaveText(
        /Set up verification/,
      );
      s.expect(Locator.attr("data-slot", "checks")).toBeAbsent();
    }),
  );
});

describe("a delivery that ended with no attempt", () => {
  /** A machine's delivery no machine took: no attempt to choose. */
  const nobodyTookIt = () =>
    withBilling(machine(), (lane) => ({
      ...lane,
      status: "failed",
      attempts: 0,
      steps: [
        { _tag: "Waited", reason: "machine", from: at(0), to: at(60 * 60_000) },
        {
          _tag: "Ended",
          at: at(60 * 60_000),
          reason: "noMachineListening",
          attempts: 0,
        },
      ],
    }));

  it.effect("is replayed from its lane, on the axis and on a phone", () =>
    Effect.gen(function* () {
      const s = yield* open(nobodyTookIt(), { request: checkedRequest(null) });
      s.loaded("attempt", billingAnswered());
      const replay = HtmlLocator.role("button", {
        name: "Replay delivery to kai-desktop",
      });
      s.expect(onPhone(replay)).toExist();
      // The lane's button goes once the delivery is pending again, so
      // focus moves to the detail, where its outcome comes.
      s.click(onAxis(replay)).expectExact(ReplayDelivery, HtmlCommand.Focus);
      expect(s.pending[0]?.command.args).toMatchObject({
        deliveryId: deliveryId(6),
      });
      s.expect(onAxis(replay)).toHaveAttribute("data-loading");
      s.resolve(HtmlCommand.Focus, { found: true });
      s.resolve(
        ReplayDelivery,
        RequestPageMessage.FailedReplayDelivery({
          deliveryId: deliveryId(6),
          message: "This does not exist in this environment.",
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "This does not exist in this environment.",
      );
    }),
  );

  it.effect(
    "replayed, it is pressable again once a read shows it waiting for a machine",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(RequestPageNoDeps, props());
        story
          .loaded("request", checkedRequest(null))
          .loaded("timeline", nobodyTookIt())
          .loaded("replayPlan", offered)
          .keepPending("attempt");
        const press = RequestPageMessage.ClickedReplayDelivery({
          deliveryId: deliveryId(6),
        });
        story.send(press).expectExact(ReplayDelivery, HtmlCommand.Focus);
        story.resolve(HtmlCommand.Focus, { found: true });
        story.resolve(
          ReplayDelivery,
          RequestPageMessage.SucceededReplayDelivery({
            deliveryId: deliveryId(6),
          }),
        );
        // Answered, the read still says it failed: held.
        story.send(press).expectNone();
        expect(story.model.replayedUnread).toHaveLength(1);
        // Read again, it waits for a machine, which may take an hour:
        // nothing more to wait for here.
        story.loaded(
          "timeline",
          withBilling(nobodyTookIt(), (lane) => ({
            ...lane,
            status: "pending",
            steps: [
              ...lane.steps,
              { _tag: "Replayed", at: at(61 * 60_000), by: null },
              {
                _tag: "Waited",
                reason: "machine",
                from: at(61 * 60_000),
                to: null,
              },
            ],
          })),
        );
        expect(story.model.replayedUnread).toEqual([]);
      }),
  );

  it.effect(
    "a lane with attempts replays from an attempt's detail instead",
    () =>
      Effect.gen(function* () {
        const s = yield* open(retrying());
        s.loaded("attempt", billingAnswered());
        s.expect(Locator.attr("data-slot", "replay-lane")).toBeAbsent();
      }),
  );
});

describe("on a phone, held", () => {
  it.effect(
    "the stages are rows to choose, Route saying it was skipped, and Deliver too",
    () =>
      Effect.gen(function* () {
        const s = yield* open(checkedTimeline(verdict(failures.NoMatch)), {
          request: checkedRequest(verdict(failures.NoMatch)),
        });
        // What the strip of stages did on a phone, the rows do.
        const verify = onPhone(
          HtmlLocator.role("button", { name: "Verify: Held" }),
        );
        s.expect(verify).toHaveAttribute("aria-pressed", "true");
        const route = onPhone(
          HtmlLocator.role("button", { name: "Route: Skipped" }),
        );
        s.expect(route).toHaveAttribute("aria-pressed", "false");
        s.expect(
          onPhone(Locator.attr("data-slot", "nothing-delivered")),
        ).toHaveText(/Deliver Skipped/);
        s.click(route).expectExact(Router.PatchSearch);
        expect(s.pending[0]?.command.args).toMatchObject({
          patch: { step: "route", attempt: undefined },
        });
        s.resolve(Router.PatchSearch, "navigated");
      }),
  );
});

describe("on a phone", () => {
  it.effect(
    "each lane is a list, the time since the line before in the margin",
    () =>
      Effect.gen(function* () {
        const s = yield* open(retrying());
        s.loaded("attempt", billingAnswered());
        s.expect(
          onPhone(HtmlLocator.role("button", { name: "Verify: Verified" })),
        ).toExist();
        s.expect(onPhone(Locator.attr("data-lane", "billing"))).toHaveText(
          /Retrying.*Attempt 1 · 503 · 312 ms.*Attempt 2 · 500 · 640 ms.*in 1 m 12 sNext attempt/,
        );
        s.expect(onPhone(Locator.attr("data-lane", "kai-laptop"))).toHaveText(
          /4 m 12 sWaiting for your machine/,
        );
        s.expect(
          onPhone(
            HtmlLocator.role("button", {
              name: "Attempt 2: 500, 640 milliseconds, after a wait of 30 seconds",
            }),
          ),
        ).toHaveAttribute("aria-pressed", "true");
      }),
  );
});

describe("on a phone, a delivery that used up its retries", () => {
  it.effect("says where they ran out, before a replay", () =>
    Effect.gen(function* () {
      const s = yield* open(failedThenReplayed(), {
        search: { attempt: attemptId(5, 7) },
      });
      s.loaded("attempt", billingAnswered());
      s.expect(onPhone(Locator.attr("data-lane", "deploys"))).toHaveText(
        /Attempt 6 · .*Retries used up.*Replayed.*Attempt 7/,
      );
    }),
  );
});

describe("choosing on the timeline", () => {
  it.effect("an attempt: the address says it, and it is read whole", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(RequestPageNoDeps, props());
      story
        .loaded("request", checkedRequest(verdict(passed())))
        .loaded("timeline", retrying());
      // Nothing chosen: billing's second, read at once.
      const attemptArgs = () =>
        story.queryInfo.find((query) => query.name === "attempt")?.args;
      expect(attemptArgs()).toEqual({
        environmentId,
        deliveryId: deliveryId(2),
        attemptId: attemptId(2, 2),
      });
      story.loaded("attempt", billingAnswered());

      story
        .send(RequestPageMessage.ChoseAttempt({ attemptId: attemptId(1, 1) }))
        .expectExact(Router.PatchSearch);
      expect(story.pending[0]?.command.args).toMatchObject({
        patch: { attempt: attemptId(1, 1), step: undefined },
        history: "replace",
      });
      story.resolve(Router.PatchSearch, "navigated");
      story.props(props({ attempt: attemptId(1, 1) }));
      expect(attemptArgs()).toEqual({
        environmentId,
        deliveryId: deliveryId(1),
        attemptId: attemptId(1, 1),
      });
      story.loaded("attempt", billingAnswered());
    }),
  );

  it.effect("a stage: the address says it, and no attempt is read", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(RequestPageNoDeps, props());
      story
        .loaded("request", checkedRequest(verdict(passed())))
        .loaded("timeline", retrying())
        .loaded("attempt", billingAnswered());
      story
        .send(RequestPageMessage.ChoseStep({ step: "route" }))
        .expectExact(Router.PatchSearch);
      expect(story.pending[0]?.command.args).toMatchObject({
        patch: { step: "route", attempt: undefined },
      });
      story.resolve(Router.PatchSearch, "navigated");
      story.props(props({ step: "route" }));
      expect(
        story.queryInfo.find((query) => query.name === "attempt")?.args,
      ).toBeUndefined();
    }),
  );

  it.effect("clicking a bar or a stage's row asks for it", () =>
    Effect.gen(function* () {
      const s = yield* open(retrying());
      s.loaded("attempt", billingAnswered());
      s.click(
        onAxis(
          HtmlLocator.role("button", {
            name: "Attempt 1: 200, 84 milliseconds",
          }),
        ),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { attempt: attemptId(1, 1) },
      });
      s.resolve(Router.PatchSearch, "navigated");
      s.click(
        onAxis(HtmlLocator.role("button", { name: "Verify: Verified" })),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { step: "verify", attempt: undefined },
      });
      s.resolve(Router.PatchSearch, "navigated");
    }),
  );

  it.effect(
    "who replayed is read only where a member did, and sign-in is on",
    () =>
      Effect.gen(function* () {
        const members = (story: {
          readonly queryInfo: ReadonlyArray<{
            readonly name: string;
            readonly args: unknown;
          }>;
        }) => story.queryInfo.find((query) => query.name === "members")?.args;
        const signedIn = yield* Story.make(
          RequestPageNoDeps,
          props({}, workspaceId),
        );
        signedIn
          .loaded("request", checkedRequest(verdict(failures.NoMatch)))
          .loaded("timeline", heldThenReleased());
        expect(members(signedIn)).toEqual({ workspaceId });
        signedIn.loaded("members", []);

        const local = yield* Story.make(RequestPageNoDeps, props());
        local
          .loaded("request", checkedRequest(verdict(failures.NoMatch)))
          .loaded("timeline", heldThenReleased());
        expect(members(local)).toBeUndefined();
      }),
  );
});

describe("the countdown", () => {
  it.effect(
    "ticks once a second only while a delivery waits for its next attempt",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(RequestPageNoDeps, props());
        story
          .loaded("request", checkedRequest(verdict(passed())))
          .loaded("timeline", retrying())
          .loaded("attempt", billingAnswered());
        expect(story.subscriptions).toEqual(["countdown"]);
        story.send(
          RequestPageMessage.Ticked({
            now: DateTime.add(now, { seconds: 12 }),
          }),
        );
        expect(story.model.clock).toEqual(DateTime.add(now, { seconds: 12 }));

        const settled = yield* Story.make(RequestPageNoDeps, props());
        settled
          .loaded("request", checkedRequest(verdict(passed())))
          .loaded("timeline", heldThenReleased());
        expect(settled.subscriptions).toEqual([]);

        const s = yield* open(retrying());
        s.loaded("attempt", billingAnswered());
        s.subscription(
          "countdown",
          RequestPageMessage.Ticked({
            now: DateTime.add(now, { seconds: 12 }),
          }),
        );
        s.expect(onAxis(Locator.attr("data-slot", "countdown"))).toHaveText(
          "next attempt in 1 m",
        );
      }),
  );
});
