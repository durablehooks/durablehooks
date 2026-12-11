/**
 * The time axis a request's timeline is drawn on (docs/timeline.md, "The
 * time axis"): moments in, a place for each and the breaks out. One axis is
 * shared by every row, so what happened at the same time lines up.
 *
 * Between two neighbouring moments the axis is as wide as the interval is
 * long, ever more slowly: up to a second it is `4 px + 56 px × √(Δ / 1 s)`,
 * so a 3 ms check and an 84 ms attempt are both visible and still in order;
 * over a second it is a break of 56 px, labelled with its length. Then what
 * is not a break is stretched, at most six times, to the room the card
 * has, and the breaks keep their width.
 *
 * The room is the browser's to know, so a place is not a number of pixels
 * but two: the breaks before it, and the flexible width before it as it is
 * at its narrowest. `left` writes that as CSS, which the browser stretches
 * to the room there is (`min(100% - breaks, 6 × flexible)`), and the
 * timeline's narrowest width (`minWidth`) is what makes it scroll when even
 * that does not fit. `offset` is the same rule in pixels, for a room given,
 * which is what the tests and the mockup read.
 *
 * When the lanes still do not fit, a run of three or more attempts that
 * failed the same way is drawn as one bar, the run's last kept apart
 * (`runs`). Whether they fit is decided against `room`, the room a card has
 * on a wide screen, since the drawing is the same whatever the window.
 *
 * Pure, so every rule is a test.
 */
import type {
  AttemptStep,
  Step,
} from "@durablehooks/delivery/domain/RequestTimeline";
import { DateTime } from "effect";

/** A second, in milliseconds: the longest interval drawn to scale. */
export const second = 1000;
/** How wide a break is drawn, whatever its length. */
export const breakWidth = 56;
/** How far what is not a break may be stretched to fill the room. */
export const maxStretch = 6;
/**
 * The room a timeline's card has for its axis on a wide screen, beside the
 * names of its rows and the words after its last moment: what folding a
 * long lane is decided against.
 */
export const room = 640;

/** How wide an interval of at most a second is, before it is stretched. */
export const gapWidth = (millis: number): number =>
  4 + 56 * Math.sqrt(Math.max(0, millis) / second);

/**
 * Where a moment is: the breaks before it, and the width before it of
 * what is not a break, at its narrowest.
 */
export interface Place {
  readonly breaks: number;
  readonly flex: number;
}

/** An interval over a second, drawn as a break. */
export interface Break {
  readonly from: number;
  readonly to: number;
  /** Where the break begins. */
  readonly at: Place;
}

export interface Axis {
  /** Every moment, in milliseconds, each once, in order. */
  readonly moments: ReadonlyArray<number>;
  /** Where each of `moments` is. */
  readonly places: ReadonlyArray<Place>;
  readonly breaks: ReadonlyArray<Break>;
  /** The width of what is not a break, at its narrowest. */
  readonly flex: number;
  /**
   * A break of its own after the last moment, for what is still going on
   * (a wait for a machine, a pause): it has no end to draw to.
   */
  readonly tail: boolean;
}

/** The axis of `moments`, with a `tail` after them when something lasts. */
export const make = (
  moments: Iterable<number>,
  options: { readonly tail?: boolean } = {},
): Axis => {
  const sorted = [...new Set(moments)]
    .filter((moment) => Number.isFinite(moment))
    .sort((a, b) => a - b);
  const places: Array<Place> = [];
  const breaks: Array<Break> = [];
  let flex = 0;
  sorted.forEach((moment, index) => {
    const before = sorted[index - 1];
    if (before !== undefined) {
      const gap = moment - before;
      if (gap > second) {
        breaks.push({
          from: before,
          to: moment,
          at: { breaks: breaks.length, flex },
        });
      } else {
        flex += gapWidth(gap);
      }
    }
    places.push({ breaks: breaks.length, flex });
  });
  return {
    moments: sorted,
    places,
    breaks,
    flex,
    tail: options.tail === true && sorted.length > 0,
  };
};

const start: Place = { breaks: 0, flex: 0 };

/**
 * Where a moment is. One that is not among the axis's moments is placed
 * between its neighbours, in proportion; one before the first is at the
 * start, and one after the last at the last.
 */
export const place = (axis: Axis, moment: number): Place => {
  const { moments, places } = axis;
  let low = 0;
  let high = moments.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const at = moments[middle] ?? 0;
    if (at === moment) {
      return places[middle] ?? start;
    }
    if (at < moment) {
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  const before = places[high];
  const after = places[low];
  if (before === undefined) {
    return places[0] ?? start;
  }
  if (after === undefined) {
    return before;
  }
  const from = moments[high] ?? 0;
  const to = moments[low] ?? 0;
  const share = (moment - from) / (to - from);
  // Inside a break, a share of the break's own width, so a bar that spans
  // one still ends inside it.
  return after.breaks > before.breaks
    ? {
        breaks: before.breaks + share,
        flex: before.flex,
      }
    : {
        breaks: before.breaks,
        flex: before.flex + share * (after.flex - before.flex),
      };
};

/** The end of the axis: after its last moment, and its tail. */
export const end = (axis: Axis): Place => ({
  breaks: axis.breaks.length + (axis.tail ? 1 : 0),
  flex: axis.flex,
});

/** The width the breaks take, the tail's included: it never stretches. */
export const fixed = (axis: Axis): number => end(axis).breaks * breakWidth;

/** The axis at its narrowest, nothing stretched. */
export const minWidth = (axis: Axis): number => fixed(axis) + axis.flex;

/** The axis at its widest, stretched as far as it goes. */
export const maxWidth = (axis: Axis): number =>
  fixed(axis) + maxStretch * axis.flex;

/** How far what is not a break is stretched in `room`: one to six times. */
export const stretch = (axis: Axis, room: number): number =>
  axis.flex > 0
    ? Math.min(maxStretch, Math.max(1, (room - fixed(axis)) / axis.flex))
    : 1;

/** How far from the start a place is, in pixels, in `room`. */
export const offsetOf = (axis: Axis, at: Place, room: number): number =>
  at.breaks * breakWidth + stretch(axis, room) * at.flex;

/** How far from the start a moment is, in pixels, in `room`. */
export const offset = (axis: Axis, moment: number, room: number): number =>
  offsetOf(axis, place(axis, moment), room);

/** How wide the axis is in `room`. */
export const width = (axis: Axis, room: number): number =>
  offsetOf(axis, end(axis), room);

/** Whether the axis fits in `room` at its narrowest. */
export const fits = (axis: Axis, room: number): boolean =>
  minWidth(axis) <= room;

const px = (value: number): string => `${Math.round(value * 100) / 100}px`;

/**
 * A place as CSS, for `left` or `width` inside a box as wide as the room:
 * the breaks before it, and its share of what is not a break, stretched to
 * the room there is and never past six times.
 */
export const cssOf = (axis: Axis, at: Place): string => {
  const breaks = at.breaks * breakWidth;
  if (axis.flex === 0 || at.flex === 0) {
    return px(breaks);
  }
  const share = Math.round((at.flex / axis.flex) * 10_000) / 10_000;
  return `calc(${px(breaks)} + min(100% - ${px(fixed(axis))}, ${px(maxStretch * axis.flex)}) * ${share})`;
};

/** Where a moment is, as CSS: `cssOf` its place. */
export const left = (axis: Axis, moment: number): string =>
  cssOf(axis, place(axis, moment));

/**
 * How wide the stretch from one place to another is, as CSS. Used for a
 * bar or a wait, whose start is `left` of the first.
 */
export const span = (axis: Axis, from: Place, to: Place): string =>
  cssOf(axis, {
    breaks: Math.max(0, to.breaks - from.breaks),
    flex: Math.max(0, to.flex - from.flex),
  });

/**
 * Where each burst begins: the first moment, and the first after each
 * break. A clock is written at these, where there is room.
 */
export const bursts = (axis: Axis): ReadonlyArray<number> => {
  const first = axis.moments[0];
  return first === undefined
    ? []
    : [first, ...axis.breaks.map((each) => each.to)];
};

/**
 * The bursts whose clock has room, each written only if it begins after
 * the one before ends: `widthOf` says how wide a moment's label is. Read at
 * the axis's narrowest, so a clock that has room there has room at any
 * width.
 */
export const clocks = (
  axis: Axis,
  widthOf: (moment: number) => number,
): ReadonlyArray<number> => {
  let free = Number.NEGATIVE_INFINITY;
  const shown: Array<number> = [];
  for (const moment of bursts(axis)) {
    const at = offset(axis, moment, 0);
    if (at < free) {
      continue;
    }
    shown.push(moment);
    free = at + widthOf(moment);
  }
  return shown;
};

/** About how wide a label of `characters` in the axis's type is, in pixels. */
export const labelWidth = (characters: number): number => characters * 6.8 + 10;

// Runs of attempts that failed the same way.

/**
 * Attempts of one lane drawn as one bar: three or more in a row that
 * failed the same way, the last of the run left out of it.
 */
export interface Run {
  readonly _tag: "Run";
  /** How they failed: the status, or the kind of failure. */
  readonly failedAs: string;
  readonly attempts: ReadonlyArray<typeof AttemptStep.Type>;
}

/** A step as it is drawn: as it is, or folded into a run. */
export type Drawn = Step | Run;

/**
 * How an attempt failed, for telling whether two failed alike: its status
 * when it answered with anything but a success, else the kind of failure.
 * One the dispatcher refused to send (`notSent`) is recorded as
 * unreachable, and is kept apart from a destination that could not be
 * reached. `null` for one that succeeded.
 */
export const failedAs = (attempt: typeof AttemptStep.Type): string | null => {
  if (attempt.notSent !== undefined) {
    return "NotSent";
  }
  if (attempt.outcome !== "Responded") {
    return attempt.outcome;
  }
  return attempt.status !== null &&
    attempt.status >= 200 &&
    attempt.status < 300
    ? null
    : String(attempt.status);
};

/** The smallest run worth drawing as one bar. */
export const minRun = 3;

/**
 * A lane's steps with each run of `minRun` or more attempts that failed
 * the same way, with nothing but the waits for their retries between them,
 * drawn as one bar. The run's last attempt stays apart, with the wait
 * before it: it is the one a person most often wants.
 */
export const runs = (steps: ReadonlyArray<Step>): ReadonlyArray<Drawn> => {
  const drawn: Array<Drawn> = [];
  let index = 0;
  while (index < steps.length) {
    const step = steps[index];
    if (step === undefined) {
      break;
    }
    const how = step._tag === "Attempt" ? failedAs(step) : null;
    if (step._tag !== "Attempt" || how === null) {
      drawn.push(step);
      index += 1;
      continue;
    }
    const run: Array<typeof AttemptStep.Type> = [step];
    let next = index + 1;
    for (;;) {
      const wait = steps[next];
      const attempt = steps[next + 1];
      if (
        wait?._tag !== "Waited" ||
        wait.reason !== "retry" ||
        attempt?._tag !== "Attempt" ||
        failedAs(attempt) !== how
      ) {
        break;
      }
      run.push(attempt);
      next += 2;
    }
    if (run.length < minRun) {
      drawn.push(step);
      index += 1;
      continue;
    }
    drawn.push({ _tag: "Run", failedAs: how, attempts: run.slice(0, -1) });
    // The wait before the last, and the last.
    drawn.push(...steps.slice(next - 2, next));
    index = next;
  }
  return drawn;
};

/** The moments a lane's steps are drawn at. */
export const momentsOf = (steps: ReadonlyArray<Drawn>): Array<number> =>
  steps.flatMap((step): Array<number> => {
    switch (step._tag) {
      case "Attempt":
        return [ms(step.startedAt), ms(step.startedAt) + step.durationMillis];
      case "Run": {
        const first = step.attempts[0];
        const last = step.attempts.at(-1);
        return first === undefined || last === undefined
          ? []
          : [ms(first.startedAt), ms(last.startedAt) + last.durationMillis];
      }
      case "Waited":
        return step.to === null
          ? [ms(step.from)]
          : [ms(step.from), ms(step.to)];
      case "Folded":
        return [ms(step.from), ms(step.to)];
      case "Replayed":
      case "Cancelled":
      case "Retargeted":
      case "Next":
      case "Ended":
        return [ms(step.at)];
    }
  });

/** Whether a lane has something still going on, with no end to draw to. */
export const lasts = (steps: ReadonlyArray<Drawn>): boolean =>
  steps.some((step) => step._tag === "Waited" && step.to === null);

const ms = (time: DateTime.Utc): number => DateTime.toEpochMillis(time);
