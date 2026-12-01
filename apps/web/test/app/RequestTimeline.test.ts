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
import { Query, Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import {
  ReplayDelivery,
  RequestPageMessage,
  RequestPageNoDeps,
} from "../../src/app/pages/requests/RequestPage.ts";
import { GetTimeline } from "../../src/app/queries/GetTimeline.ts";
import { AppRoute, type TimelineStep } from "../../src/app/routes.ts";
import { deliveryId, environmentId, now, requestId } from "./fixtures.ts";
import {
  at,
  attemptId,
  billingAnswered,
  checkedTimeline,
  failedThenReplayed,
  heldThenReleased,
  machine,
  members,
  retrying,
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
const pipeline = (stage: string) =>
  Locator.inside(
    Locator.attr("data-stage", stage),
    Locator.attr("data-slot", "stage-said"),
  );
const attemptCard = Locator.attr("data-slot", "attempt");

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
        s.loaded(
          "request",
          options.request ?? checkedRequest(verdict(passed())),
        ).loaded("timeline", timeline);
      }),
  );

describe("the timeline's states", () => {
  it.effect(
    "retrying: the pipeline, a lane per delivery, and a countdown to the next attempt",
    () =>
      Effect.gen(function* () {
        const s = yield* open(retrying());
        // Nothing chosen: the last thing that went wrong, billing's second.
        s.loaded("attempt", billingAnswered());

        s.expect(pipeline("received")).toHaveText(
          "POST · 2.1 KB · application/json",
        );
        s.expect(pipeline("verify")).toHaveText("Verified as Stripe");
        s.expect(pipeline("route")).toHaveText("Sent to 3 destinations");
        s.expect(pipeline("deliver")).toHaveText(
          "2 delivered, 1 retrying in 1 m 12 s",
        );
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
      }),
  );

  it.effect(
    "held, then released: both checks on the Verify row, named who checked again",
    () =>
      Effect.gen(function* () {
        const s = yield* open(heldThenReleased(), { workspace: workspaceId });
        s.loaded("members", members);

        s.expect(pipeline("verify")).toHaveText(
          "Held 41 m 12 s, then verified",
        );
        s.expect(
          onAxis(Locator.text("Signature did not match · held")),
        ).toExist();
        s.expect(
          onAxis(
            Locator.text("Checked again by Sam Rivera · verified, released"),
          ),
        ).toExist();
        // Nothing chosen: what went wrong first, the Verify stage.
        const card = Locator.attr("data-slot", "verification");
        s.expect(card).toExist();
        s.expect(
          Locator.inside(card, Locator.attr("data-check", "arrival")),
        ).toHaveText(/Checked on arrival/);
        s.expect(
          Locator.inside(card, Locator.attr("data-check", "again")),
        ).toHaveText(/Checked again by Sam Rivera/);
        s.expect(pipeline("deliver")).toHaveText("Delivered to 2 of 2");
      }),
  );

  it.effect(
    "not routed: each stage that did nothing says why, and the way to set it up",
    () =>
      Effect.gen(function* () {
        const s = yield* open(unrouted(), { request: shopifyRequest() });

        s.expect(pipeline("verify")).toHaveText("Not verified");
        s.expect(pipeline("route")).toHaveText("No connection for shopify");
        s.expect(pipeline("deliver")).toHaveText("Nothing to deliver");
        s.expect(onAxis(Locator.attr("data-slot", "not-verified"))).toHaveText(
          "Not verified: shopify does not verify its webhooks · Set up verification",
        );
        s.expect(
          onAxis(HtmlLocator.role("link", { name: "Set up verification" })),
        ).toHaveAttribute("href", `/env/${environmentId}/sources/shopify`);
        s.expect(Locator.attr("data-slot", "nothing-delivered")).toHaveText(
          /Sent nowhere/,
        );
        // Nothing chosen: Route, which sent it nowhere.
        s.expect(Locator.attr("data-slot", "route")).toHaveText(
          /No connection sends shopify anywhere/,
        );
      }),
  );

  it.effect(
    "failed, then replayed: a run of timeouts drawn as one bar, the last apart",
    () =>
      Effect.gen(function* () {
        const s = yield* open(failedThenReplayed());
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
        s.expect(onAxis(Locator.text("Failed after 6 attempts"))).toExist();
        s.expect(onAxis(Locator.text("Replayed with an API key"))).toExist();
        s.expect(onAxis(Locator.text("200 · 140 ms"))).toExist();
        s.expect(pipeline("deliver")).toHaveText("Delivered to 2 of 2");
        s.expect(Locator.attr("data-slot", "no-response")).toHaveText(
          "No response: the destination did not answer within 30 s, so the attempt was ended.",
        );
      }),
  );

  it.effect("a run's attempt chosen lists the others in it", () =>
    Effect.gen(function* () {
      const s = yield* open(failedThenReplayed(), {
        search: { attempt: attemptId(5, 3) },
      });
      s.loaded("attempt", timedOut(3));
      s.expect(Locator.attr("data-slot", "run")).toHaveText(
        /Drawn as one bar: 5 attempts that failed alike/,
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
        s.expect(
          onAxis(Locator.text("dh listen · localhost:3000/api/stripe")),
        ).toHaveCount(1);
        // Still waiting: as long as it has, up to now.
        s.expect(
          onAxis(Locator.text("waiting for your machine · 6 m")),
        ).toExist();
        s.expect(pipeline("deliver")).toHaveText(
          "1 delivered, 1 waiting for your machine",
        );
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
        s.expect(Locator.text("Its value is not kept")).toExist();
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
            "Also signed with the previous secret ending c0de, accepted while it is rolled",
          ),
        ).toExist();
        s.expect(
          Locator.text(
            "Stripe signature made fresh with the source's secret ending 7b21",
          ),
        ).toExist();
        s.expect(Locator.text("x-durablehooks-verified")).toExist();
        s.expect(
          Locator.text(
            "The other 3 headers were forwarded as the sender sent them:",
          ),
        ).toExist();
        // Named, so a header of the sender's we dropped is told apart.
        s.expect(Locator.attr("data-slot", "forwarded")).toHaveText(
          "content-type, user-agent, accept",
        );
        s.expect(Locator.attr("data-slot", "not-recorded")).toBeAbsent();
        // The way to the Headers tab.
        s.click(HtmlLocator.role("button", { name: "see them under Headers" }));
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
        name: "Replay the delivery to billing",
      });
      s.click(replay).expectExact(ReplayDelivery);
      expect(s.pending[0]?.command.args).toEqual({
        environmentId,
        requestId: requestId(1),
        pushed: true,
        deliveryId: deliveryId(2),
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
          /Send a new webhook to a path that names a connected source/,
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
        s.expect(route).toHaveText(
          /Connect it to a destination and replay this request/,
        );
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
        ).toHaveText(/released unchecked/);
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
        name: "Replay the delivery to kai-desktop",
      });
      s.expect(onPhone(replay)).toExist();
      s.click(onAxis(replay)).expectExact(ReplayDelivery);
      expect(s.pending[0]?.command.args).toMatchObject({
        deliveryId: deliveryId(6),
      });
      s.expect(onAxis(replay)).toHaveAttribute("data-loading");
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
  it.effect("Route says it is not routed, and can still be chosen", () =>
    Effect.gen(function* () {
      const s = yield* open(checkedTimeline(verdict(failures.NoMatch)), {
        request: checkedRequest(verdict(failures.NoMatch)),
      });
      s.expect(
        onPhone(
          HtmlLocator.role("button", {
            name: "Not routed until it passes a check",
          }),
        ),
      ).toExist();
      s.expect(onPhone(Locator.text("Routed ·"))).toBeAbsent();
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
          onPhone(Locator.text("Received · POST · 2.1 KB · application/json")),
        ).toExist();
        s.expect(onPhone(Locator.attr("data-lane", "billing"))).toHaveText(
          /Attempt 1 · 503 · 312 ms.*Attempt 2 · 500 · 640 ms.*in 1 m 12 sNext attempt/,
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
        onAxis(
          HtmlLocator.role("button", { name: "Verify: Verified as Stripe" }),
        ),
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
