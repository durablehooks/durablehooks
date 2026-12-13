/**
 * The pieces every screen says the same things with: a delivery's state,
 * a summary of a request's deliveries, what a destination answered, what
 * a list shows when it could not be read, and how fresh it is kept. The look of each is the
 * component library's; what they say is the dashboard's.
 */
import type { DeliveryCounts } from "@durablehooks/delivery/domain/DeliveryCounts";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { Html } from "@effect/ui/html";
import { type DateTime, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { State } from "#ui/state";
import { Dot, DotRow, Live, Status, type Tone } from "#ui/status";
import * as Format from "#lib/format";
import * as DeliveryState from "../domain/DeliveryState.ts";
import * as WatchRules from "../domain/WatchRules.ts";
import { AppRoute, href } from "../routes.ts";
import type { Failure } from "../services/Failure.ts";

/** The colour of a delivery's state, wherever a dot shows it. */
export const statusTones: Readonly<Record<Delivery["status"], Tone>> = {
  delivered: "success",
  failed: "destructive",
  pending: "warning",
  /** Stopped by hand: nothing happened, and nothing will. */
  cancelled: "none",
};

/**
 * The dot of each state, from the status it is read off. Retrying is still
 * pending, and has the same open ring: the words beside it say the rest.
 */
export const stateTones: Readonly<
  Record<DeliveryState.DeliveryState["_tag"], Tone>
> = {
  Delivered: statusTones.delivered,
  Failed: statusTones.failed,
  Retrying: statusTones.pending,
  Pending: statusTones.pending,
  Cancelled: statusTones.cancelled,
};

/**
 * A delivery's state, as a dot and a word. One that is retrying says when
 * its next attempt is, with the exact moment for a pointer.
 */
export const DeliveryStatus = <M>(
  h: Html.H<M>,
  state: DeliveryState.DeliveryState,
  now: DateTime.Utc,
) =>
  Status(h).children(
    Dot(h, { tone: stateTones[state._tag] }),
    DeliveryState.label(state),
    state._tag === "Retrying" && [
      " ",
      h.span
        .class(cn("text-muted-foreground max-md:hidden"))
        .attr("title", Format.moment(state.nextAttemptAt))
        .children(`in ${Format.between(now, state.nextAttemptAt)}`),
    ],
  );

/**
 * Where a request's deliveries stand: a dot for each, and the count that
 * matters most (failures, then what is still pending, then successes,
 * then what was cancelled). With none, **Captured**: kept and shown, and
 * sent nowhere, since routing gave its source no handler. (A held request
 * has none either; its screens say **Held** in this one's place.)
 *
 * With `brief`, as a list says it, one delivery is its state alone
 * (**Delivered**, **Failed**): "1 of 1" says nothing more, and a narrow
 * row has no room for it. Several keep their count.
 */
export const DeliverySummary = <M>(
  h: Html.H<M>,
  counts: DeliveryCounts,
  options: { readonly brief?: boolean | undefined } = {},
) => {
  const cancelled = counts.cancelled ?? 0;
  const total = counts.pending + counts.delivered + counts.failed + cancelled;
  if (total === 0) {
    return Status(h, { class: cn("text-muted-foreground") })
      .attrs({ "data-slot": "captured", title: capturedTitle })
      .children(Dot(h, { tone: "none" }), "Captured");
  }
  const [status, count]: [Delivery["status"], number] =
    counts.failed > 0
      ? ["failed", counts.failed]
      : counts.pending > 0
        ? ["pending", counts.pending]
        : counts.delivered > 0
          ? ["delivered", counts.delivered]
          : ["cancelled", cancelled];
  if (options.brief === true && total === 1) {
    return Status(h).children(
      Dot(h, { tone: statusTones[status] }),
      status.charAt(0).toUpperCase() + status.slice(1),
    );
  }
  const dots: Array<Delivery["status"]> = [
    ...Array.from({ length: counts.delivered }, () => "delivered" as const),
    ...Array.from({ length: counts.pending }, () => "pending" as const),
    ...Array.from({ length: counts.failed }, () => "failed" as const),
    ...Array.from({ length: cancelled }, () => "cancelled" as const),
  ];
  return Status(h).children(
    DotRow(h).children(
      // More than a handful of dots says nothing a number does not.
      dots
        .slice(0, 8)
        .map((each, index) =>
          Dot(h, { tone: statusTones[each], size: "sm" }).key(String(index)),
        ),
    ),
    `${count} of ${total} ${status}`,
  );
};

/** Why a request with no delivery says **Captured**, for a pointer. */
export const capturedTitle = "No handler: kept here, sent nowhere";

/** What a delivery's destination last answered, in a few words. */
export const responseText = (
  delivery: Pick<
    Delivery,
    "status" | "lastOutcome" | "responseStatus" | "lastDurationMillis"
  >,
): { readonly code: string | null; readonly text: string } => {
  switch (delivery.lastOutcome) {
    case "Responded":
      return {
        code: String(delivery.responseStatus ?? ""),
        text: Format.reason(delivery.responseStatus ?? 0),
      };
    case "TimedOut":
      return {
        code: null,
        text:
          delivery.lastDurationMillis === null
            ? "Timed out"
            : `Timed out after ${Format.duration(delivery.lastDurationMillis)}`,
      };
    case "Unreachable":
      return { code: null, text: "Could not connect" };
    case null:
      return {
        code: null,
        text: delivery.status === "pending" ? "Not sent yet" : "No attempt",
      };
  }
};

/** A delivery's last response, as a list cell shows it. */
export const Response = <M>(
  h: Html.H<M>,
  delivery: Parameters<typeof responseText>[0],
) => {
  const { code, text } = responseText(delivery);
  return code === null
    ? h.span.class(cn("text-muted-foreground")).children(text)
    : h.span.children(
        Code(h).children(code),
        " ",
        h.span.class(cn("text-muted-foreground max-md:hidden")).children(text),
      );
};

/** Why a read failed, when it failed in a way the dashboard names. */
export const failureOf = <A>(
  result: AsyncResult.AsyncResult<A, Failure>,
): Failure | undefined => Option.getOrUndefined(AsyncResult.error(result));

/** What a card or table shows when its data could not be read. */
export const Problem = <M>(h: Html.H<M>, failure: Failure | undefined) =>
  State(h, {
    alert: true,
    title:
      failure?.reason === "signed-out"
        ? "You are signed out"
        : failure?.reason === "forbidden"
          ? "You do not have access"
          : failure?.reason === "not-found"
            ? "Not found"
            : "This could not be loaded",
    text:
      failure?.message ?? "Something went wrong. Reload the page to try again.",
    action:
      failure?.reason === "signed-out"
        ? // A full load asks again who is signed in, and shows the way in.
          // The router leaves a link with a `target` to the browser, so
          // this one loads the page afresh instead of being followed in
          // place, where the answer from before would still stand.
          h.a
            .class(buttonVariants({ variant: "outline", size: "sm" }))
            .attrs({ href: href(AppRoute.Home()), target: "_top" })
            .children("Sign in again")
        : undefined,
  });

/**
 * How fresh a screen is kept, in its header: "Live", with its pulse, only
 * while the environment pushes what happens (`services/Watcher.ts`), and
 * otherwise what is true instead, that the screen is read again every few
 * seconds, or that a reload is needed to be pushed to again.
 */
export const Freshness = <M>(h: Html.H<M>, freshness: WatchRules.Freshness) =>
  Live(h, {
    live: freshness === "live",
    quiet:
      freshness === "reload"
        ? `Refreshing every ${WatchRules.pollEverySeconds}s · Reload for live`
        : `Refreshing every ${WatchRules.pollEverySeconds}s`,
  });
