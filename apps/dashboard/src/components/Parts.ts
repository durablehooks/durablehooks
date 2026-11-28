/**
 * The small pieces every screen is drawn from: a status and its dot, a
 * summary of a request's deliveries, and what a list shows while it loads,
 * when it is empty and when it could not be read.
 */
import type { DeliveryCounts } from "@durablehooks/delivery/application/Requests";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { Html } from "@effect/ui/html";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as Format from "../domain/Format.ts";
import type { Failure } from "../services/Failure.ts";

type Kind = "delivered" | "failed" | "pending" | "none";

export const Dot = <M>(h: Html.H<M>, kind: Kind) => h.span.class("dot", kind);

const labels: Readonly<Record<Delivery["status"], string>> = {
  delivered: "Delivered",
  failed: "Failed",
  pending: "Pending",
};

/** A delivery's state, as a dot and a word. */
export const Status = <M>(h: Html.H<M>, status: Delivery["status"]) =>
  h.span.class("st").children(Dot(h, status), labels[status]);

/**
 * Where a request's deliveries stand: a dot for each, and the count that
 * matters most (failures, then what is still pending, then successes).
 */
export const DeliverySummary = <M>(h: Html.H<M>, counts: DeliveryCounts) => {
  const total = counts.pending + counts.delivered + counts.failed;
  if (total === 0) {
    return h.span.class("st faint").children(Dot(h, "none"), "Not routed");
  }
  const [kind, count]: [Exclude<Kind, "none">, number] =
    counts.failed > 0
      ? ["failed", counts.failed]
      : counts.pending > 0
        ? ["pending", counts.pending]
        : ["delivered", counts.delivered];
  const dots: Array<Exclude<Kind, "none">> = [
    ...Array.from({ length: counts.delivered }, () => "delivered" as const),
    ...Array.from({ length: counts.pending }, () => "pending" as const),
    ...Array.from({ length: counts.failed }, () => "failed" as const),
  ];
  return h.span.class("st").children(
    h.span.class("minidots").children(
      // More than a handful of dots says nothing a number does not.
      dots.slice(0, 8).map((each, index) => Dot(h, each).key(String(index))),
    ),
    `${count} of ${total} ${kind}`,
  );
};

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
export const Response = <M>(h: Html.H<M>, delivery: Delivery) => {
  const { code, text } = responseText(delivery);
  return code === null
    ? h.span.class("muted").children(text)
    : h.span.children(
        h.span.class("code").children(code),
        " ",
        h.span.class("muted opt").children(text),
      );
};

/** What a card or table shows before its data has arrived. */
export const Loading = <M>(h: Html.H<M>, what = "Loading…") =>
  h.div.class("state").attr("aria-busy", "true").children(what);

/** What a card or table shows when there is nothing to list. */
export const Empty = <M>(h: Html.H<M>, title: string, text?: string) =>
  h.div
    .class("state")
    .children(
      h.strong.children(title),
      text !== undefined && h.p.children(text),
    );

/** Why a read failed, when it failed in a way the dashboard names. */
export const failureOf = <A>(
  result: AsyncResult.AsyncResult<A, Failure>,
): Failure | undefined => Option.getOrUndefined(AsyncResult.error(result));

/** What a card or table shows when its data could not be read. */
export const Problem = <M>(h: Html.H<M>, failure: Failure | undefined) =>
  h.div
    .class("state")
    .attr("role", "alert")
    .children(
      h.strong.children(
        failure?.reason === "signed-out"
          ? "You are signed out"
          : failure?.reason === "forbidden"
            ? "You do not have access"
            : failure?.reason === "not-found"
              ? "Not found"
              : "This could not be loaded",
      ),
      h.p.children(
        failure?.message ??
          "Something went wrong. Reload the page to try again.",
      ),
      failure?.reason === "signed-out" &&
        // A full reload asks again who is signed in, and shows the way in.
        h.a
          .class("btn")
          .attr("href", globalThis.location?.href ?? "")
          .children("Sign in again"),
    );
