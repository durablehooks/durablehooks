/**
 * A request's timeline, as its page draws it (docs/timeline.md): one card,
 * a compact list by destination, with an optional chart showing each
 * delivery on one time axis, every attempt a bar that can be chosen, every
 * wait a labelled break. A row says its stage's name and its state in a
 * word; why, and what each attempt came to in full, are the detail of
 * what is chosen, below the card. Verify and Route are chosen by their
 * rows, an attempt by its bar.
 *
 * View functions, in the page's own messages: choosing a stage or an
 * attempt is the `choose` the page gives. What is said is
 * `domain/Timeline.ts`'s and where it goes `domain/TimelineAxis.ts`'s; the
 * look is the component library's (`#ui/track`).
 *
 * It is a list to a screen reader, row by row, each attempt a button named
 * in words ("Attempt 2: 500, 1.2 seconds, after a wait of 30 seconds"),
 * the bars beside the words and never instead of them. Narrower than
 * `sm` there is no axis: the stages are rows to choose, as on the axis,
 * and each lane a list of what happened in it, the time since the line
 * before in the margin.
 */
import type { Timeline as TimelineData } from "@durablehooks/api/Timeline";
import type { Lane } from "@durablehooks/delivery/domain/RequestTimeline";
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { DateTime, Duration } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { Card, CardHeader, CardTitle } from "#ui/card";
import {
  StageMark,
  TrackBar,
  TrackBox,
  TrackBreak,
  TrackBreakLabel,
  TrackCell,
  TrackCut,
  TrackDot,
  TrackFlag,
  TrackHeading,
  TrackLabel,
  TrackLegend,
  TrackListItem,
  TrackName,
  TrackNext,
  TrackRow,
  TrackRows,
  TrackScroller,
  TrackTick,
  TrackWait,
  trackNameWidth,
  trackPadding,
} from "#ui/track";
import * as Words from "../domain/Timeline.ts";
import * as Axis from "../domain/TimelineAxis.ts";

const ms = (time: DateTime.Utc): number => DateTime.toEpochMillis(time);

/** A length after a CSS place: words written just after a bar. */
const after = (css: string, px: number): string => `calc(${css} + ${px}px)`;

/** What the page tells the timeline, and what it is told back. */
export interface TimelineOptions<Msg> {
  readonly timeline: TimelineData;
  readonly now: DateTime.Utc;
  /** What is chosen, as the address says or the default. */
  readonly chosen: Words.Choice;
  readonly names: Words.Names;
  readonly choose: (choice: Words.Choice) => Msg;
  /**
   * Replay for a delivery that ended with no attempt (a machine's no
   * machine took): it has no attempt's detail to replay it from, so its
   * lane offers it where it ended.
   */
  readonly replay: (lane: Lane) => Msg;
  /** Whether a replay of the lane's delivery is under way. */
  readonly replaying: (lane: Lane) => boolean;
  /**
   * Drawn in a narrow column whatever the window's width (the panel beside
   * a list): no axis, as on a phone.
   */
  readonly narrow?: boolean | undefined;
}

/** Hidden on a phone, or always where the timeline is drawn narrow. */
const wideOnly = (narrow: boolean | undefined) =>
  narrow === true ? "hidden" : "max-sm:hidden";

/**
 * Whether a lane's step is where it ended with nothing to choose, and so
 * offers its own Replay: its last, of a failed or cancelled lane with no
 * attempt.
 */
const replayedFromLane = (lane: Lane, last: boolean): boolean =>
  last &&
  lane.attempts === 0 &&
  (lane.status === "failed" || lane.status === "cancelled");

const isChosen = (chosen: Words.Choice, choice: Words.Choice): boolean =>
  chosen._tag === "Step"
    ? choice._tag === "Step" && choice.step === chosen.step
    : choice._tag === "Attempt" && choice.attemptId === chosen.attemptId;

/** A stage as its row says it, on the axis and on a phone alike. */
interface Stage {
  readonly key: "received" | "verify" | "route" | "deliver";
  readonly title: string;
  readonly state: Words.StageState;
  /** Its state in a word; none for Received, which is always done. */
  readonly word: string | null;
  /** What choosing its row chooses, if it can be chosen. */
  readonly choice: Words.Choice | null;
}

/**
 * The stages before the lanes: Received, Verify and Route; and Deliver
 * too, as a row of its own, when there is no lane to say how it stands.
 */
const stagesOf = (timeline: TimelineData): ReadonlyArray<Stage> => {
  const outgoing = timeline.request.source?.startsWith("@");
  const verify = Words.verifyOf(timeline);
  const route = Words.routeOf(timeline);
  const deliver = Words.deliverOf(timeline);
  return [
    {
      key: "received",
      title: outgoing ? "Published" : "Received",
      state: "done",
      word: null,
      choice: null,
    },
    ...(outgoing
      ? []
      : [
          {
            key: "verify",
            title: "Verify",
            state: verify.state,
            word: Words.verifyWord(verify),
            choice: { _tag: "Step", step: "verify" },
          } as const,
        ]),
    {
      key: "route",
      title: "Route",
      state: route.state,
      word: Words.routeWord(route),
      choice: { _tag: "Step", step: "route" },
    },
    ...(timeline.lanes.length === 0
      ? [
          {
            key: "deliver",
            title: "Deliver",
            state: deliver.state,
            word: Words.deliverWord(deliver),
            choice: null,
          } as const,
        ]
      : []),
  ];
};

/**
 * A row's name in a line: its mark, its title, and its state in a word at
 * the end, red where it failed.
 */
const StageName = <M>(
  h: Html.H<M>,
  title: string,
  word: string | null,
  state: Words.StageState,
) => [
  StageMark(h, { state }),
  h.span
    .class(
      cn("truncate font-medium", state === "idle" && "text-faint-foreground"),
    )
    .children(title),
  word !== null && " ",
  word !== null &&
    h.span
      .attr("data-slot", "stage-state")
      .class(
        cn(
          "ml-auto shrink-0 pl-2 text-xs",
          state === "failed"
            ? "text-destructive"
            : state === "idle"
              ? "text-faint-foreground"
              : "text-muted-foreground",
        ),
      )
      .children(word),
];

/** A stage's row, as a button that chooses it where it can be chosen. */
const StageChooser = <M>(
  h: Html.H<M>,
  options: TimelineOptions<M>,
  stage: Stage,
  className: string,
) => {
  const line = StageName(h, stage.title, stage.word, stage.state);
  if (stage.choice === null) {
    return h.span
      .class(cn("flex min-w-0 items-center gap-1.5", className))
      .children(line);
  }
  const pressed = isChosen(options.chosen, stage.choice);
  return h.button
    .attrs({
      type: "button",
      "aria-pressed": pressed ? "true" : "false",
      "aria-label": `${stage.title}: ${stage.word ?? ""}`,
    })
    .class(
      cn(
        "flex min-w-0 cursor-pointer items-center gap-1.5 text-left hover:bg-accent",
        className,
      ),
    )
    .on("click", options.choose(stage.choice))
    .children(line);
};

/** Replay for a lane that ended with no attempt, named for its delivery. */
const ReplayLane = <M>(h: Html.H<M>, options: TimelineOptions<M>, lane: Lane) =>
  Button(h, {
    variant: "outline",
    size: "sm",
    loading: options.replaying(lane),
    onPress: options.replay(lane),
  })
    .attrs({
      "aria-label": `Replay delivery to ${lane.destination}`,
      "data-slot": "replay-lane",
    })
    .children("Replay delivery");

// The card.

interface DrawnLane {
  readonly lane: Lane;
  readonly drawn: ReadonlyArray<Axis.Drawn>;
}

/**
 * The lanes as they are drawn, and the axis they share with the stages:
 * each attempt as it is, or, when even that does not fit the room a card
 * has, runs of attempts that failed alike as one bar.
 */
export const layout = (
  timeline: TimelineData,
): { readonly axis: Axis.Axis; readonly lanes: ReadonlyArray<DrawnLane> } => {
  const verify = Words.verifyOf(timeline);
  const route = Words.routeOf(timeline);
  const stages = [
    ms(timeline.request.receivedAt),
    ...verify.checks.map((check) => ms(check.at)),
    ...(route.at === null ? [] : [ms(route.at)]),
    ...route.destinations.map((destination) => ms(destination.at)),
  ];
  const build = (lanes: ReadonlyArray<DrawnLane>) =>
    Axis.make(
      [...stages, ...lanes.flatMap((lane) => Axis.momentsOf(lane.drawn))],
      { tail: lanes.some((lane) => Axis.lasts(lane.drawn)) },
    );
  const each = timeline.lanes.map((lane) => ({ lane, drawn: lane.steps }));
  const axis = build(each);
  if (Axis.fits(axis, Axis.room)) {
    return { axis, lanes: each };
  }
  const folded = timeline.lanes.map((lane) => ({
    lane,
    drawn: Axis.runs(lane.steps),
  }));
  return { axis: build(folded), lanes: folded };
};

/** The words written for a step's outcome before a wait: `503`. */
const outcomeBefore = (step: Axis.Drawn | undefined): string | null =>
  step?._tag === "Attempt"
    ? Words.outcomeWord(step)
    : step?._tag === "Run"
      ? Words.runLabel(step.attempts)
      : null;

/**
 * The timeline's card: a row per stage, then a lane per delivery, all on
 * one axis. With no lane (held, or sent nowhere), Deliver is a row of its
 * own that says so in its word.
 */
export const TimelineCard = <M, B extends View.Input<M, unknown> = never>(
  h: Html.H<M>,
  options: TimelineOptions<M> & {
    /** What the card's head says beside its title: how fresh it is. */
    readonly beside?: B | undefined;
  },
) => {
  const { timeline, now, chosen, names, choose } = options;
  const { axis, lanes } = layout(timeline);
  const verify = Words.verifyOf(timeline);
  const route = Words.routeOf(timeline);
  const source = timeline.request.source;
  const at = (time: DateTime.Utc) => Axis.left(axis, ms(time));
  const minWidth =
    trackNameWidth + trackPadding + Axis.minWidth(axis) + Axis.breakWidth;

  const breaks = axis.breaks.map((each, index) =>
    TrackBreak(h, {
      left: Axis.cssOf(axis, each.at),
      width: Axis.breakWidth,
    }).key(`break-${index}`),
  );

  /** A stage's row: its name, and what happened in it on the axis. */
  const stageRow = <T extends View.Input<M, unknown>>(stage: Stage, track: T) =>
    TrackRow(h, {
      chosen: stage.choice !== null && isChosen(chosen, stage.choice),
    })
      .key(stage.key)
      .attrs({
        "data-row": stage.key,
        "data-stage": stage.key,
        "data-state": stage.state,
        "data-slot": stage.key === "deliver" ? "nothing-delivered" : undefined,
      })
      .children(
        TrackName(h).children(
          StageChooser(h, options, stage, cn("-mx-1 rounded-sm px-1 py-0.5")),
        ),
        TrackCell(h).children(TrackBox(h).children(breaks, track)),
      );

  // Along the top: a clock where each burst begins, and each break's length.
  const shownClocks = Axis.clocks(axis, (moment) =>
    Axis.labelWidth(
      Words.axisClock(DateTime.makeUnsafe(moment), undefined).length,
    ),
  );
  const ticks = TrackRow(h, { class: cn("border-t-0") })
    .key("axis")
    .attr("aria-hidden", "true")
    .children(
      TrackName(h, { class: cn("min-h-10") }),
      TrackCell(h, { class: cn("min-h-10") }).children(
        TrackBox(h).children(
          shownClocks.map((moment, index) => {
            const before = shownClocks[index - 1];
            return TrackTick(h, { left: Axis.left(axis, moment) })
              .key(`tick-${moment}`)
              .children(
                Words.axisClock(
                  DateTime.makeUnsafe(moment),
                  before === undefined
                    ? undefined
                    : DateTime.makeUnsafe(before),
                ),
              );
          }),
          axis.breaks.map((each, index) =>
            TrackBreakLabel(h, {
              left: Axis.cssOf(axis, each.at),
              width: Axis.breakWidth,
            })
              .key(`length-${index}`)
              .children(Words.length(each.to - each.from)),
          ),
        ),
      ),
    );

  /**
   * A moment on a stage's row: a dot, its words to a pointer and a screen
   * reader. The row's word says how the stage stands, and the detail
   * below why, so nothing is written beside it.
   */
  const moment = (
    key: string,
    time: DateTime.Utc,
    tone: "success" | "destructive" | "link",
    said: string,
  ) => [
    TrackDot(h, { tone, left: at(time) })
      .key(key)
      .attr("title", `${said} · ${Words.clockMillis(time)}`),
    h.span.key(`${key}-said`).class(cn("sr-only")).children(said),
  ];

  const received = moment(
    "received",
    timeline.request.receivedAt,
    "success",
    `${timeline.request.source?.startsWith("@") ? "Published" : "Received"} at ${Words.clockMillis(timeline.request.receivedAt)}`,
  );

  const verifyTrack = [
    ...verify.checks.flatMap((check, index) =>
      moment(
        `check-${index}`,
        check.at,
        check.verification?.status === "failed" ? "destructive" : "success",
        Words.checkLine(check, names),
      ),
    ),
    ...verify.checks.slice(1).flatMap((check, index) => {
      const before = verify.checks[index];
      if (before === undefined) return [];
      const from = Axis.place(axis, ms(before.at));
      const to = Axis.place(axis, ms(check.at));
      return [
        TrackWait(h, {
          left: after(Axis.cssOf(axis, from), 6),
          width: after(Axis.span(axis, from, to), -12),
        }).key(`check-wait-${index}`),
      ];
    }),
  ];

  // Held or sent nowhere, Route did nothing, and its row's word says so.
  const routeTrack =
    route.state !== "done" || route.at === null
      ? null
      : [
          ...moment(
            "routed",
            route.at,
            "success",
            Words.routeLine(route, source),
          ),
          ...route.destinations
            .filter((destination) => destination.by === "replay")
            .flatMap((destination) =>
              moment(
                destination.deliveryId,
                destination.at,
                "link",
                `${destination.destination} added by a replay`,
              ),
            ),
        ];

  /** Everything drawn on a lane's track. */
  const laneTrack = ({ lane, drawn }: DrawnLane) =>
    drawn.map((step, index) => {
      const key = `${index}`;
      switch (step._tag) {
        case "Attempt": {
          const from = Axis.place(axis, ms(step.startedAt));
          const to = Axis.place(axis, ms(step.startedAt) + step.durationMillis);
          const ok = Words.succeeded(step);
          const left = Axis.cssOf(axis, from);
          const width = Axis.span(axis, from, to);
          const end = Axis.cssOf(axis, to);
          const waited =
            drawn === lane.steps
              ? Words.waitBefore(lane.steps, index)
              : waitedBefore(drawn, index);
          const choice = {
            _tag: "Attempt",
            attemptId: step.attemptId,
          } as const;
          const cuts = axis.breaks.filter(
            (each) =>
              each.from >= ms(step.startedAt) &&
              each.to <= ms(step.startedAt) + step.durationMillis,
          );
          return h.span.key(key).children(
            TrackBar(h, {
              left,
              width,
              tone: ok ? "success" : "destructive",
              chosen: isChosen(chosen, choice),
            })
              .attrs({
                "aria-label": Words.attemptSentence(step, waited),
                "data-attempt": step.attemptId,
              })
              .on("click", choose(choice)),
            cuts.map((each, cut) =>
              TrackCut(h, {
                left: after(
                  Axis.cssOf(axis, {
                    breaks: each.at.breaks + 0.5,
                    flex: each.at.flex,
                  }),
                  -3.5,
                ),
              }).key(`cut-${cut}`),
            ),
            drawn[index + 1]?._tag !== "Waited" &&
              TrackLabel(h, {
                left: after(end, 8),
                mono: true,
                tone: ok ? "success" : "destructive",
              })
                .attr("aria-hidden", "true")
                .children(Words.attemptLabel(step)),
          );
        }
        case "Run": {
          const first = step.attempts[0];
          const last = step.attempts.at(-1);
          if (first === undefined || last === undefined) return null;
          const from = Axis.place(axis, ms(first.startedAt));
          const to = Axis.place(axis, ms(last.startedAt) + last.durationMillis);
          return h.span.key(key).children(
            TrackBar(h, {
              left: Axis.cssOf(axis, from),
              width: Axis.span(axis, from, to),
              tone: "run",
              chosen:
                chosen._tag === "Attempt" &&
                step.attempts.some(
                  (attempt) => attempt.attemptId === chosen.attemptId,
                ),
            })
              .attrs({
                "aria-label": Words.runSentence(step.attempts),
                "data-run": first.attemptId,
              })
              .on(
                "click",
                choose({ _tag: "Attempt", attemptId: first.attemptId }),
              ),
          );
        }
        case "Waited": {
          const from = Axis.place(axis, ms(step.from));
          const to =
            step.to === null ? Axis.end(axis) : Axis.place(axis, ms(step.to));
          const before = drawn[index - 1];
          const outcome =
            step.reason === "retry" ? outcomeBefore(before) : null;
          const beforeAt =
            before?._tag === "Attempt"
              ? at(before.startedAt)
              : before?._tag === "Run" && before.attempts[0] !== undefined
                ? at(before.attempts[0].startedAt)
                : Axis.cssOf(axis, from);
          const words = Words.waitLine(step, now);
          // A retry's words run from the attempt before it; where they
          // would run into what follows, the outcome alone, as the break
          // above says how long.
          const beforeStart =
            before?._tag === "Attempt"
              ? ms(before.startedAt)
              : before?._tag === "Run" && before.attempts[0] !== undefined
                ? ms(before.attempts[0].startedAt)
                : ms(step.from);
          const long = outcome === null ? words : `${outcome} · ${words}`;
          const room =
            (step.to === null
              ? Axis.width(axis, Axis.room)
              : Axis.offset(axis, ms(step.to), Axis.room)) -
            Axis.offset(axis, beforeStart, Axis.room);
          const said =
            outcome !== null && Axis.labelWidth(long.length) > room
              ? outcome
              : long;
          return h.span.key(key).children(
            TrackWait(h, {
              left: after(Axis.cssOf(axis, from), 4),
              width: after(Axis.span(axis, from, to), -8),
            }),
            TrackLabel(h, {
              left: after(beforeAt, 2),
              place: "below",
              tone: outcome === null ? "default" : "destructive",
            })
              // A retry's wait is in the next attempt's words already.
              .attr("aria-hidden", step.reason === "retry" ? "true" : "false")
              .children(said),
          );
        }
        case "Replayed":
          return h.span.key(key).children(
            TrackFlag(h, { tone: "link", left: at(step.at) }),
            TrackLabel(h, {
              left: after(at(step.at), 4),
              place: "above",
              tone: "link",
            }).children(Words.replayedLine(step.by, names)),
          );
        case "Cancelled": {
          const replays = replayedFromLane(lane, index === drawn.length - 1);
          return h.span.key(key).children(
            TrackFlag(h, { tone: "faint", left: at(step.at) }),
            TrackLabel(h, {
              left: after(at(step.at), 10),
              tone: "faint",
              class: cn("pointer-events-auto inline-flex items-center gap-2"),
            })
              .attr("data-slot", "cancelled")
              .children(
                Words.cancelledLine(step.by, names),
                replays && ReplayLane(h, options, lane),
              ),
          );
        }
        case "Retargeted":
          return h.span.key(key).children(
            TrackFlag(h, { tone: "link", left: at(step.at) }),
            TrackLabel(h, {
              left: after(at(step.at), 4),
              place: "above",
              tone: "link",
            }).children(Words.retargetedLine(step.url)),
          );
        case "Next":
          return h.span.key(key).children(
            TrackNext(h, { left: at(step.at) }),
            TrackLabel(h, { left: after(at(step.at), 28) })
              .attr("data-slot", "countdown")
              .attr("title", Words.clockMillis(step.at))
              .children(Words.nextLine(step, now)),
          );
        case "Ended": {
          // The lane's word says it failed; why is written where it ended
          // only when no attempt says it, beside its own Replay.
          const why = Words.endedWhy(step);
          const replays = replayedFromLane(lane, index === drawn.length - 1);
          return h.span.key(key).children(
            TrackFlag(h, { tone: "destructive", left: at(step.at) }).attr(
              "title",
              Words.endedText(step),
            ),
            h.span
              .class(cn("sr-only"))
              .children(`${Words.endedLine(step)}. ${Words.endedText(step)}`),
            (why !== null || replays) &&
              TrackLabel(h, {
                left: after(at(step.at), 10),
                tone: "destructive",
                class: cn("pointer-events-auto inline-flex items-center gap-2"),
              }).children(
                why !== null &&
                  h.span.attr("aria-hidden", "true").children(why),
                replays && ReplayLane(h, options, lane),
              ),
          );
        }
        case "Folded": {
          const from = Axis.place(axis, ms(step.from));
          return h.span.key(key).children(
            TrackLabel(h, {
              left: Axis.cssOf(axis, from),
              place: "below",
            }).children(Words.foldedLine(step.attempts)),
          );
        }
      }
    });

  const laneRows = lanes.map((drawn) =>
    TrackRow(h)
      .key(drawn.lane.deliveryId)
      .attrs({
        "data-lane": drawn.lane.destination,
        "data-state": Words.laneState(drawn.lane),
        "aria-label": `${drawn.lane.destination}: ${Words.laneLine(drawn.lane)}`,
      })
      .children(
        // Where it is sent is the attempt's detail, and the name's title.
        TrackName(h)
          .attr("title", Words.laneAddress(drawn.lane))
          .children(
            h.span
              .class(cn("flex min-w-0 items-center gap-1.5"))
              .children(
                StageName(
                  h,
                  drawn.lane.destination,
                  Words.laneWord(drawn.lane),
                  Words.laneState(drawn.lane),
                ),
              ),
          ),
        TrackCell(h).children(TrackBox(h).children(breaks, laneTrack(drawn))),
      ),
  );

  const stages = stagesOf(timeline);
  const receivedStage = stages.find((stage) => stage.key === "received");
  const verifyStage = stages.find((stage) => stage.key === "verify");
  const routeStage = stages.find((stage) => stage.key === "route");
  const deliverStage = stages.find((stage) => stage.key === "deliver");

  const grid = TrackScroller(h, { class: cn(wideOnly(options.narrow)) })
    .key("axis")
    .attr("data-slot", "timeline-axis")
    .children(
      TrackRows(h, { minWidth })
        .attr("aria-label", "What happened, stage by stage")
        .children(
          ticks,
          receivedStage !== undefined && stageRow(receivedStage, received),
          verifyStage !== undefined && stageRow(verifyStage, verifyTrack),
          routeStage !== undefined && stageRow(routeStage, routeTrack),
          // With lanes, each says how it stands; with none, Deliver does.
          ...(deliverStage === undefined
            ? [
                TrackHeading(h, { words: "Deliver" }).key("deliver"),
                ...laneRows,
              ]
            : [stageRow(deliverStage, null)]),
        ),
    );

  return Card(h, { class: cn("relative mb-4 overflow-hidden") })
    .attrs({ "aria-label": "Timeline", "data-slot": "timeline" })
    .children(
      CardHeader(h).children(
        CardTitle(h).children("Timeline"),
        h.span.class(cn("flex-1")),
        options.beside,
      ),
      h.details
        .class(cn("peer group", wideOnly(options.narrow)))
        .key("timings")
        .children(
          h.summary
            .attr("data-slot", "timing-toggle")
            .class(
              cn(
                "absolute top-2 left-25 cursor-pointer rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted group-open:bg-muted group-open:text-foreground",
              ),
            )
            .children("Timing chart"),
          grid,
          axis.breaks.length > 0 &&
            Legend(h, options.narrow).key("legend").attr("data-slot", "legend"),
        ),
      DeliveryList(h, options).key("list"),
    );
};

/** The wait just before a drawn step, as the lane's words need it. */
const waitedBefore = (
  drawn: ReadonlyArray<Axis.Drawn>,
  index: number,
): number | null => {
  const before = drawn[index - 1];
  return before?._tag === "Waited" && before.to !== null
    ? ms(before.to) - ms(before.from)
    : null;
};

/**
 * The one thing the drawing shows that nothing on it says: time folded,
 * every long wait drawn the same width. Only where a wait was folded, for
 * the eye only. A bar says its own outcome, and the next attempt's
 * outline its countdown.
 */
const Legend = <M>(h: Html.H<M>, narrow: boolean | undefined) =>
  TrackLegend(h, {
    class: cn(wideOnly(narrow)),
    items: [
      {
        swatch: "folded",
        label: "Folded time",
        title: "Each wait over a second is drawn the same width",
      },
    ],
  });

/**
 * The default timeline groups attempts by destination. The stages are rows, chosen
 * as on the axis, each its name and its word; then each lane a list of
 * what happened in it, the time since the line before in the margin.
 */
const DeliveryList = <M>(h: Html.H<M>, options: TimelineOptions<M>) => {
  const { timeline, now, chosen, names, choose } = options;
  const gap = (from: DateTime.Utc, to: DateTime.Utc) =>
    `+${Words.length(ms(to) - ms(from))}`;

  const stages = stagesOf(timeline).map((stage) =>
    h.li
      .key(stage.key)
      .attrs({
        "data-stage": stage.key,
        "data-state": stage.state,
        "data-slot": stage.key === "deliver" ? "nothing-delivered" : undefined,
      })
      .class(cn("min-w-0 border-t", stage.key === "deliver" && "col-span-full"))
      .children(
        StageChooser(
          h,
          options,
          stage,
          cn(
            "w-full px-4 py-2.5",
            stage.choice !== null &&
              isChosen(chosen, stage.choice) &&
              "bg-accent",
          ),
        ),
      ),
  );

  const lane = (each: Lane) => {
    let previous = Words.routeOf(timeline).at ?? timeline.request.receivedAt;
    const items = each.steps.flatMap((step, index) => {
      switch (step._tag) {
        case "Attempt": {
          const line = TrackListItem(h, { gap: gap(previous, step.startedAt) })
            .key(step.attemptId)
            .children(
              h.span.children(
                h.button
                  .attrs({
                    type: "button",
                    "aria-pressed": isChosen(chosen, {
                      _tag: "Attempt",
                      attemptId: step.attemptId,
                    })
                      ? "true"
                      : "false",
                    "aria-label": Words.attemptSentence(
                      step,
                      Words.waitBefore(each.steps, index),
                    ),
                  })
                  .class(
                    cn(
                      "cursor-pointer rounded-sm px-1.5 py-1 text-left hover:bg-muted max-sm:text-xs aria-pressed:bg-muted aria-pressed:font-medium",
                      Words.succeeded(step)
                        ? "text-foreground"
                        : "text-destructive",
                    ),
                  )
                  .on(
                    "click",
                    choose({ _tag: "Attempt", attemptId: step.attemptId }),
                  )
                  .children(
                    `Attempt ${step.number} · ${Words.outcomeWord(step)} · ${Words.length(step.durationMillis)}`,
                  ),
              ),
            );
          previous = DateTime.addDuration(
            step.startedAt,
            Duration.millis(step.durationMillis),
          );
          return [line];
        }
        case "Next":
          return [
            TrackListItem(h, { gap: Words.countdown(step.at, now) })
              .key(`next-${index}`)
              .children(
                h.span
                  .class(cn("text-muted-foreground"))
                  .children(
                    step.retryAfter === true
                      ? `Next attempt · ${Words.askedBy}`
                      : "Next attempt",
                  ),
              ),
          ];
        case "Replayed": {
          const line = TrackListItem(h, { gap: gap(previous, step.at) })
            .key(`replayed-${index}`)
            .children(
              h.span
                .class(cn("text-link"))
                .children(Words.replayedLine(step.by, names)),
            );
          previous = step.at;
          return [line];
        }
        case "Cancelled": {
          const replays = replayedFromLane(
            each,
            index === each.steps.length - 1,
          );
          const line = TrackListItem(h, { gap: gap(previous, step.at) })
            .key(`cancelled-${index}`)
            .children(
              h.span.children(
                h.span
                  .class(cn("block text-faint-foreground"))
                  .attr("data-slot", "cancelled")
                  .children(Words.cancelledLine(step.by, names)),
                replays &&
                  h.span
                    .class(cn("mt-1.5 block"))
                    .children(ReplayLane(h, options, each)),
              ),
            );
          previous = step.at;
          return [line];
        }
        case "Retargeted":
          return [
            TrackListItem(h, { gap: "" })
              .key(`retargeted-${index}`)
              .children(
                h.span
                  .class(cn("break-all text-link"))
                  .children(Words.retargetedLine(step.url)),
              ),
          ];
        case "Ended": {
          // The lane's word says it failed; this line says where, and why:
          // a machine's reason, or its retries used up, which a lane
          // replayed since would otherwise not show.
          const why = Words.endedWhy(step);
          const replays = replayedFromLane(
            each,
            index === each.steps.length - 1,
          );
          return [
            TrackListItem(h, { gap: "" })
              .key(`ended-${index}`)
              .children(
                h.span.children(
                  h.span
                    .class(cn("block text-destructive"))
                    .attr(
                      "title",
                      why === null ? undefined : Words.endedText(step),
                    )
                    .children(why ?? Words.endedText(step)),
                  replays &&
                    h.span
                      .class(cn("mt-1.5 block"))
                      .children(ReplayLane(h, options, each)),
                ),
              ),
          ];
        }
        case "Waited":
          return step.reason === "retry"
            ? []
            : [
                TrackListItem(h, {
                  gap: Words.length(ms(step.to ?? now) - ms(step.from)),
                })
                  .key(`waited-${index}`)
                  .children(
                    h.span
                      .class(cn("text-muted-foreground"))
                      .children(
                        step.reason === "machine"
                          ? "Waiting for your machine"
                          : "Paused",
                      ),
                  ),
              ];
        case "Folded":
          return [
            TrackListItem(h, { gap: "" })
              .key(`folded-${index}`)
              .children(
                h.span
                  .class(cn("text-muted-foreground"))
                  .children(Words.foldedLine(step.attempts)),
              ),
          ];
      }
    });
    return h.li
      .key(each.deliveryId)
      .class(
        cn(
          "col-span-full min-w-0 border-t px-4 py-3",
          options.narrow !== true &&
            "md:grid md:grid-cols-3 md:items-start md:gap-4",
        ),
      )
      .attrs({
        "data-lane": each.destination,
        "data-state": Words.laneState(each),
      })
      .children(
        h.div.class(cn("min-w-0")).children(
          h.div
            .class(cn("mb-1 flex min-w-0 items-center gap-1.5"))
            .attr("title", Words.laneAddress(each))
            .children(
              StageName(
                h,
                each.destination,
                Words.laneWord(each),
                Words.laneState(each),
              ),
            ),
          h.p
            .class(cn("truncate text-xs text-muted-foreground"))
            .attr("title", Words.laneAddress(each))
            .children(Words.laneAddress(each)),
        ),
        h.ol.class(cn("col-span-2 min-w-0")).children(items),
      );
  };

  return h.div
    .class(cn(options.narrow !== true && "sm:peer-open:hidden"))
    .attr("data-slot", "timeline-list")
    .children(
      h.ol
        .class(cn(options.narrow !== true && "md:grid md:grid-cols-3"))
        .attr("aria-label", "What happened, stage by stage")
        .children(
          stages,
          timeline.lanes.length > 0 &&
            h.li
              .key("deliver")
              .class(
                cn(
                  "col-span-full border-t bg-muted/50 px-4 pt-2 pb-1.5 text-2xs font-medium tracking-wide text-faint-foreground uppercase",
                ),
              )
              .children("Deliveries"),
          timeline.lanes.map(lane),
        ),
    );
};
