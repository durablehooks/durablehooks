/**
 * A request's timeline, as its page draws it (docs/timeline.md): the
 * pipeline, a line of four stages that says where the webhook got to; and
 * the timeline's card, a row per stage and a lane per delivery on one
 * time axis, every attempt a bar that can be chosen, every wait a labelled
 * break, and each lane's state at its end.
 *
 * View functions, in the page's own messages: choosing a stage or an
 * attempt is the `choose` the page gives. What is said is
 * `domain/Timeline.ts`'s and where it goes `domain/TimelineAxis.ts`'s; the
 * look is the component library's (`#ui/track`).
 *
 * It is a list to a screen reader, row by row, each attempt a button named
 * in words ("Attempt 2: 500, 1.2 seconds, after a wait of 30 seconds"),
 * the bars beside the words and never instead of them. Narrower than
 * `sm` there is no axis: each lane is a list of what happened in it, the
 * time since the line before in the margin.
 */
import type { Timeline as TimelineData } from "@durablehooks/api/Timeline";
import type { Lane } from "@durablehooks/delivery/domain/RequestTimeline";
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { DateTime, Duration } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { Card, CardHeader, CardTitle } from "#ui/card";
import { Code } from "#ui/code";
import { TextLink } from "#ui/link";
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
  TrackNote,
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
  /** Where setting up verification is: the source's screen, if it has one. */
  readonly sourcePage: string | null;
  /** Where connections are made. */
  readonly connections: string;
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
   * a list): the pipeline stacked and each lane a list, as on a phone.
   */
  readonly narrow?: boolean | undefined;
}

/** Hidden on a phone, or always where the timeline is drawn narrow. */
const wideOnly = (narrow: boolean | undefined) =>
  narrow === true ? "hidden" : "max-sm:hidden";

/**
 * Whether a lane's step is where it ended with nothing to choose, and so
 * offers its own Replay: its last, of a failed lane with no attempt.
 */
const replayedFromLane = (lane: Lane, last: boolean): boolean =>
  last && lane.attempts === 0 && lane.status === "failed";

const isChosen = (chosen: Words.Choice, choice: Words.Choice): boolean =>
  chosen._tag === "Step"
    ? choice._tag === "Step" && choice.step === chosen.step
    : choice._tag === "Attempt" && choice.attemptId === chosen.attemptId;

/** Text naming something as code where it says `{}`. */
const withCode = <M>(
  h: Html.H<M>,
  said: { readonly text: string; readonly code: string | null },
) => {
  const [before = "", rest = ""] = said.text.split("{}");
  return said.code === null
    ? said.text
    : [before, Code(h).children(said.code), rest];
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
      "aria-label": `Replay the delivery to ${lane.destination}`,
      "data-slot": "replay-lane",
    })
    .children("Replay");

// The pipeline.

/**
 * The four stages in a line, each with its mark and a line saying how it
 * stands: where the webhook got to, and where it stopped. Verify and
 * Route can be chosen.
 */
export const Pipeline = <M>(h: Html.H<M>, options: TimelineOptions<M>) => {
  const { timeline, now, chosen, choose } = options;
  const source = timeline.request.source;
  const stages = timeline.stages.map((stage) => {
    switch (stage._tag) {
      case "Received":
        return {
          key: "received",
          title: "Received",
          state: stage.state,
          said: Words.receivedLine(timeline.request),
          choice: null,
        };
      case "Verify":
        return {
          key: "verify",
          title: "Verify",
          state: stage.state,
          said: Words.verifyLine(stage),
          choice: { _tag: "Step", step: "verify" } as const,
        };
      case "Route":
        return {
          key: "route",
          title: "Route",
          state: stage.state,
          said: Words.routeLine(stage, source),
          choice: { _tag: "Step", step: "route" } as const,
        };
      case "Deliver":
        return {
          key: "deliver",
          title: "Deliver",
          state: stage.state,
          said: Words.deliverLine(stage, timeline.lanes, now),
          choice: null,
        };
    }
  });
  return Card(h, { class: cn("mb-4") })
    .attrs({ "aria-label": "Pipeline", "data-slot": "pipeline" })
    .children(
      h.ol
        .class(
          cn(
            "flex items-stretch p-3.5 max-sm:flex-col max-sm:gap-2.5",
            options.narrow === true && "flex-col gap-2.5",
          ),
        )
        .children(
          stages.map((stage) => {
            const body = [
              StageMark(h, { state: stage.state, class: cn("mt-0.5") }),
              h.span.class(cn("min-w-0 text-left")).children(
                h.span
                  .class(
                    cn(
                      "block font-medium",
                      stage.state === "idle" && "text-faint-foreground",
                    ),
                  )
                  .children(stage.title),
                h.span
                  .class(
                    cn(
                      "block text-xs",
                      stage.state === "idle"
                        ? "text-faint-foreground"
                        : "text-muted-foreground",
                    ),
                  )
                  .attr("data-slot", "stage-said")
                  .children(stage.said),
              ),
            ];
            const pressed =
              stage.choice !== null && isChosen(chosen, stage.choice);
            return h.li
              .key(stage.key)
              .attrs({ "data-stage": stage.key, "data-state": stage.state })
              .class(
                cn(
                  "min-w-0 flex-1 border-l pl-3.5 first:border-l-0 first:pl-0 max-sm:border-l-0 max-sm:pl-0",
                  options.narrow === true && "border-l-0 pl-0",
                ),
              )
              .children(
                stage.choice === null
                  ? h.div.class(cn("flex items-start gap-2.5")).children(body)
                  : h.button
                      .attrs({
                        type: "button",
                        "aria-pressed": pressed ? "true" : "false",
                        "aria-label": `${stage.title}: ${stage.said}`,
                      })
                      .class(
                        cn(
                          "-m-1 flex w-full cursor-pointer items-start gap-2.5 rounded-md p-1 hover:bg-accent",
                          pressed && "bg-accent",
                        ),
                      )
                      .on("click", choose(stage.choice))
                      .children(body),
              );
          }),
        ),
    );
};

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
 * one axis. `empty` is shown in the place of the lanes when there are
 * none: why nothing was delivered.
 */
export const TimelineCard = <
  M,
  C extends View.Input<M, unknown> = never,
  B extends View.Input<M, unknown> = never,
>(
  h: Html.H<M>,
  options: TimelineOptions<M> & {
    /** What stands in the place of the lanes when there are none. */
    readonly empty?: C | undefined;
    /** What the card's head says beside its title: how fresh it is. */
    readonly beside?: B | undefined;
  },
) => {
  const { timeline, now, chosen, names, choose } = options;
  const { axis, lanes } = layout(timeline);
  const verify = Words.verifyOf(timeline);
  const route = Words.routeOf(timeline);
  const deliver = Words.deliverOf(timeline);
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

  /** A row's name: its mark, its title, and a line under it. */
  const name = (
    title: string,
    lines: ReadonlyArray<string>,
    state: Words.StageState,
  ) => [
    h.span
      .class(
        cn(
          "flex min-w-0 items-center gap-1.5 font-medium",
          state === "idle" && "text-faint-foreground",
        ),
      )
      .children(
        StageMark(h, { state }),
        h.span.class(cn("truncate")).children(title),
      ),
    ...lines.map((line, index) =>
      h.span
        .key(String(index))
        .class(
          cn(
            "truncate text-xs",
            state === "idle" || index > 0
              ? "text-faint-foreground"
              : "text-muted-foreground",
          ),
        )
        .attr("title", line)
        .children(line),
    ),
  ];

  /** A stage's row, which can be chosen when `choice` is given. */
  const stageRow = <T extends View.Input<M, unknown>>(
    key: string,
    title: string,
    line: string,
    state: Words.StageState,
    track: T,
    choice: Words.Choice | null,
  ) => {
    const pressed = choice !== null && isChosen(chosen, choice);
    return TrackRow(h, { chosen: pressed })
      .key(key)
      .attr("data-row", key)
      .children(
        TrackName(h).children(
          choice === null
            ? name(title, [line], state)
            : h.button
                .attrs({
                  type: "button",
                  "aria-pressed": pressed ? "true" : "false",
                  "aria-label": `${title}: ${line}`,
                })
                .class(
                  cn(
                    "-mx-1 flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-sm px-1 text-left hover:bg-accent",
                  ),
                )
                .on("click", choose(choice))
                .children(name(title, [line], state)),
        ),
        TrackCell(h).children(TrackBox(h).children(breaks, track)),
      );
  };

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

  const received = stageRow(
    "received",
    "Received",
    Words.receivedLine(timeline.request),
    "done",
    [
      TrackDot(h, { tone: "success", left: at(timeline.request.receivedAt) }),
      TrackLabel(h, {
        left: after(at(timeline.request.receivedAt), 8),
        mono: true,
      }).children(Words.clockMillis(timeline.request.receivedAt)),
    ],
    null,
  );

  const verifyTrack =
    verify.state === "idle"
      ? TrackNote(h)
          .attr("data-slot", "not-verified")
          .children(
            withCode(h, Words.notVerified(source)),
            options.sourcePage !== null && [
              " · ",
              TextLink(h, { href: options.sourcePage }).children(
                "Set up verification",
              ),
            ],
          )
      : [
          ...verify.checks.flatMap((check, index) => {
            const failed = check.verification?.status === "failed";
            const last = index === verify.checks.length - 1;
            return [
              TrackDot(h, {
                tone: failed ? "destructive" : "success",
                left: at(check.at),
              }).key(`check-${index}`),
              TrackLabel(h, {
                left: last ? after(at(check.at), 8) : at(check.at),
                place: last ? "middle" : "below",
                tone: last ? "default" : failed ? "destructive" : "success",
              })
                .key(`check-label-${index}`)
                .children(Words.checkLine(check, names)),
            ];
          }),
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

  const routeTrack =
    route.state === "idle"
      ? TrackNote(h)
          .attr("data-slot", "not-routed")
          .children(withCode(h, Words.notRouted(source)), [
            " · ",
            TextLink(h, { href: options.connections }).children(
              "See connections",
            ),
          ])
      : // Held: the row's own line says it was skipped.
        route.state === "waiting"
        ? null
        : route.at === null
          ? TrackNote(h).children(Words.routeLine(route, source))
          : [
              TrackDot(h, { tone: "success", left: at(route.at) }),
              TrackLabel(h, { left: after(at(route.at), 8) }).children(
                Words.routeLine(route, source),
              ),
              ...route.destinations
                .filter((destination) => destination.by === "replay")
                .map((destination) =>
                  TrackDot(h, { tone: "link", left: at(destination.at) }).key(
                    destination.deliveryId,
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
        case "Ended":
          return h.span.key(key).children(
            // The lane's own line says how it ended: drawn, it is a mark.
            TrackFlag(h, { tone: "destructive", left: at(step.at) }).attr(
              "title",
              Words.endedText(step),
            ),
            h.span
              .class(cn("sr-only"))
              .children(`${Words.endedLine(step)}. ${Words.endedText(step)}`),
            replayedFromLane(lane, index === drawn.length - 1) &&
              TrackLabel(h, {
                left: after(at(step.at), 10),
                class: cn("pointer-events-auto"),
              }).children(ReplayLane(h, options, lane)),
          );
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
        "aria-label": `${drawn.lane.destination}: ${Words.laneLine(drawn.lane)}`,
      })
      .children(
        TrackName(h).children(
          name(
            drawn.lane.destination,
            [Words.laneLine(drawn.lane), Words.laneAddress(drawn.lane)],
            Words.laneState(drawn.lane),
          ),
        ),
        TrackCell(h).children(TrackBox(h).children(breaks, laneTrack(drawn))),
      ),
  );

  const grid = TrackScroller(h, { class: cn(wideOnly(options.narrow)) })
    .key("axis")
    .attr("data-slot", "timeline-axis")
    .children(
      TrackRows(h, { minWidth })
        .attr("aria-label", "What happened, stage by stage")
        .children(
          ticks,
          received,
          stageRow(
            "verify",
            "Verify",
            Words.verifyLine(verify),
            verify.state,
            verifyTrack,
            { _tag: "Step", step: "verify" },
          ),
          stageRow(
            "route",
            "Route",
            Words.routeLine(route, source),
            route.state,
            routeTrack,
            { _tag: "Step", step: "route" },
          ),
          TrackHeading(h, {
            words: `Deliver · ${Words.deliverLine(deliver, timeline.lanes, now)}`,
          }).key("deliver"),
          laneRows,
        ),
    );

  // Why nothing was delivered (held, or sent nowhere) is read at every
  // width, so it is drawn once below the axis and the phone's list.
  const nothing =
    laneRows.length === 0
      ? [
          h.div
            .key("nothing")
            .class(cn("border-t"))
            .attr("data-slot", "nothing-delivered")
            .children(options.empty),
        ]
      : [];

  return Card(h, { class: cn("mb-4 overflow-hidden") })
    .attrs({ "aria-label": "Timeline", "data-slot": "timeline" })
    .children(
      CardHeader(h).children(
        CardTitle(h).children("Timeline"),
        h.span.class(cn("flex-1")),
        options.beside,
      ),
      grid,
      PhoneList(h, options).key("list"),
      ...nothing,
      Legend(h, {
        narrow: options.narrow,
        next: timeline.lanes.some((lane) => Words.nextOf(lane) !== undefined),
        folded: axis.breaks.length > 0,
      })?.key("legend"),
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
 * What the track draws that its labels do not say, for the eye only, and
 * only when it is drawn: the next attempt's outline, and time folded. A
 * bar says its own outcome. Nothing drawn, no legend.
 */
const Legend = <M>(
  h: Html.H<M>,
  options: {
    readonly narrow: boolean | undefined;
    readonly next: boolean;
    readonly folded: boolean;
  },
) => {
  const items = [
    options.next && { swatch: "next" as const, label: "Next attempt" },
    options.folded && {
      swatch: "folded" as const,
      label: "Folded time",
      title: "Each wait over a second is drawn the same width",
    },
  ].filter((item) => item !== false);
  return items.length === 0
    ? null
    : TrackLegend(h, { class: cn(wideOnly(options.narrow)), items });
};

/**
 * The timeline narrower than `sm`: no axis, each lane a list of what
 * happened in it, the time since the line before in the margin.
 */
const PhoneList = <M>(h: Html.H<M>, options: TimelineOptions<M>) => {
  const { timeline, now, chosen, names, choose } = options;
  const verify = Words.verifyOf(timeline);
  const route = Words.routeOf(timeline);
  const source = timeline.request.source;
  const gap = (from: DateTime.Utc, to: DateTime.Utc) =>
    `+${Words.length(ms(to) - ms(from))}`;

  const chooser = (choice: Words.Choice, label: string) =>
    h.button
      .attrs({
        type: "button",
        "aria-pressed": isChosen(chosen, choice) ? "true" : "false",
      })
      .class(
        cn(
          "cursor-pointer rounded-xs text-left hover:underline",
          isChosen(chosen, choice) && "font-medium",
        ),
      )
      .on("click", choose(choice))
      .children(label);

  const stages = h.li
    .key("stages")
    .class(cn("border-t px-4 py-2.5"))
    .children(
      h.ol.children(
        // The time it arrived, and its day on a line above when that was
        // not today: the margin is no wider than a time.
        TrackListItem(h, {
          gap: Words.axisClock(timeline.request.receivedAt, now).replace(
            / (?=\S+$)/,
            "\n",
          ),
        })
          .key("received")
          .children(
            h.span.children(
              `Received · ${Words.receivedLine(timeline.request)}`,
            ),
          ),
        verify.state === "idle"
          ? TrackListItem(h, { gap: "" })
              .key("verify")
              .children(
                h.span
                  .class(cn("text-faint-foreground"))
                  .children(withCode(h, Words.notVerified(source))),
              )
          : verify.checks.map((check, index) => {
              const before = verify.checks[index - 1];
              return TrackListItem(h, {
                gap: gap(before?.at ?? timeline.request.receivedAt, check.at),
              })
                .key(`verify-${index}`)
                .children(
                  chooser(
                    { _tag: "Step", step: "verify" },
                    `${check.verification?.status === "failed" ? "✕" : "✓"} ${Words.checkLine(check, names)}`,
                  ),
                );
            }),
        TrackListItem(h, { gap: "" })
          .key("route")
          .children(
            route.state === "idle"
              ? h.span
                  .class(cn("text-faint-foreground"))
                  .children(withCode(h, Words.notRouted(source)))
              : chooser(
                  { _tag: "Step", step: "route" },
                  // Held, it was not routed: the line says so alone.
                  route.state === "waiting"
                    ? Words.routeLine(route, source)
                    : `Routed · ${Words.routeLine(route, source)}`,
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
                      "cursor-pointer text-left hover:underline",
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
                  .children("Next attempt"),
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
        case "Ended":
          return [
            TrackListItem(h, { gap: "" })
              .key(`ended-${index}`)
              .children(
                h.span.children(
                  h.span
                    .class(cn("block text-destructive"))
                    .children(Words.endedLine(step)),
                  h.span
                    .class(cn("block text-muted-foreground"))
                    .children(Words.endedText(step)),
                  replayedFromLane(each, index === each.steps.length - 1) &&
                    h.span
                      .class(cn("mt-1.5 block"))
                      .children(ReplayLane(h, options, each)),
                ),
              ),
          ];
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
      .class(cn("border-t px-4 py-2.5"))
      .attr("data-lane", each.destination)
      .children(
        h.div
          .class(cn("mb-1 flex items-center gap-1.5"))
          .children(
            StageMark(h, { state: Words.laneState(each) }),
            h.span.class(cn("font-medium")).children(each.destination),
            h.span
              .class(cn("text-xs text-muted-foreground"))
              .children(Words.laneLine(each)),
          ),
        h.ol.children(items),
      );
  };

  return h.div
    .class(cn(options.narrow !== true && "sm:hidden"))
    .attr("data-slot", "timeline-list")
    .children(
      h.ol
        .attr("aria-label", "What happened, stage by stage")
        .children(stages, timeline.lanes.map(lane)),
    );
};
