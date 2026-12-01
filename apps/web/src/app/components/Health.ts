/**
 * A destination's health, as a table cell draws it on the Overview and on
 * Connections alike (`domain/DestinationHealth.ts` holds the rule): the
 * state as a dot and a word, and what it last answered with when it is
 * next tried, or how long it took and when.
 */
import type { DestinationActivity } from "@durablehooks/delivery/application/Activity";
import type { Html } from "@effect/ui/html";
import type { DateTime } from "effect";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Code } from "#ui/code";
import { Dot, Status } from "#ui/status";
import * as DestinationHealth from "../domain/DestinationHealth.ts";

/** The state, as a dot beside its word: `Failing`, `No deliveries`. */
export const HealthStatus = <M>(
  h: Html.H<M>,
  state: DestinationHealth.State,
  options: { readonly class?: string | undefined } = {},
) =>
  Status(h, {
    class: cn(
      DestinationHealth.needsPerson(state) && "font-medium text-destructive",
      state === "Idle" && "text-muted-foreground",
      options.class,
    ),
  })
    .attr("data-health", state)
    .attr("title", DestinationHealth.explain(state))
    .children(
      Dot(h, { tone: DestinationHealth.tone(state) }),
      DestinationHealth.label(state),
    );

/**
 * What it last answered (`503 Service Unavailable`), and under it when it
 * is next tried, or how long the attempt took and how long ago.
 */
export const LastAnswer = <M>(
  h: Html.H<M>,
  destination: DestinationActivity,
  now: DateTime.Utc,
) => {
  const last = destination.lastAttempt;
  if (last === null) {
    return h.span.class(cn("text-muted-foreground")).children("No attempt");
  }
  const { code, text } = DestinationHealth.answer(last);
  const after =
    destination.retrying > 0 && destination.nextAttemptAt !== null
      ? `Next try ${DestinationHealth.nextAttempt(now, destination.nextAttemptAt)}`
      : `${Format.duration(last.durationMillis)} · ${Format.ago(now, last.at)}`;
  return h.div
    .class(cn("min-w-0 leading-snug"))
    .attr("title", Format.moment(last.at))
    .children(
      h.div
        .class(cn("truncate"))
        .children(
          code === null
            ? text
            : [
                Code(h).children(code),
                " ",
                h.span.class(cn("text-muted-foreground")).children(text),
              ],
        ),
      h.div.class(cn("truncate text-xs text-muted-foreground")).children(after),
    );
};
