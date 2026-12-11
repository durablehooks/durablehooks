/**
 * How the control plane says what an environment's deliveries did: a
 * delivery's status, how it is sent, and what its destination last
 * answered. The dashboard says the same of its own deliveries; the control
 * plane may not import it, and is shown less (no body, of a destination
 * only its host), so it has these few words of its own.
 */
import type { OperatorDelivery } from "@durablehooks/api/AdminApi";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Code } from "#ui/code";
import { Dot, Status, type Tone } from "#ui/status";

import { DateTime } from "effect";

type DeliveryStatus = OperatorDelivery["status"];

/**
 * Where a delivery stands. The contract has three statuses; a pending
 * delivery that has been attempted and waits out the wait before its next
 * attempt is retrying, read off `readyAt` and the time now, as the
 * dashboard reads it. A retry is what Durablehooks does on its own.
 */
type Standing = DeliveryStatus | "retrying";

const standingOf = (
  delivery: Pick<OperatorDelivery, "status" | "attemptCount" | "readyAt">,
  now: DateTime.Utc,
): Standing =>
  delivery.status === "pending" &&
  delivery.attemptCount > 0 &&
  DateTime.isGreaterThan(delivery.readyAt, now)
    ? "retrying"
    : delivery.status;

const tones: Readonly<Record<Standing, Tone>> = {
  delivered: "success",
  failed: "destructive",
  pending: "warning",
  retrying: "warning",
  cancelled: "none",
};

const labels: Readonly<Record<Standing, string>> = {
  delivered: "Delivered",
  failed: "Failed",
  pending: "Pending",
  retrying: "Retrying",
  cancelled: "Cancelled",
};

/**
 * A delivery's state, as a dot and a word, and for one waiting to be
 * retried, when its next attempt is.
 */
export const DeliveryState = <M>(
  h: Html.H<M>,
  delivery: Pick<OperatorDelivery, "status" | "attemptCount" | "readyAt">,
  now: DateTime.Utc,
) => {
  const standing = standingOf(delivery, now);
  return Status(h).children(
    Dot(h, { tone: tones[standing] }),
    labels[standing],
    standing === "retrying" &&
      h.span
        .class(cn("font-normal text-muted-foreground"))
        .attr("title", Format.moment(delivery.readyAt))
        .children(
          ` · next attempt in ${Format.between(now, delivery.readyAt)}`,
        ),
  );
};

/** Who sends a delivery: the cloud's dispatcher, or a machine running `dh listen`. */
export const via: Readonly<Record<OperatorDelivery["via"], string>> = {
  dispatch: "Dispatcher",
  listen: "Listening machine",
};

/** What a delivery's destination last answered, in a few words. */
export const responseText = (
  delivery: Pick<
    OperatorDelivery,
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
      return { code: null, text: "Timed out" };
    case "Unreachable":
      return { code: null, text: "Could not connect" };
    case null:
      return {
        code: null,
        text: delivery.status === "pending" ? "Not sent yet" : "No attempt",
      };
  }
};

/** A delivery's last response and how long it took, as a cell shows it. */
export const LastResponse = <M>(h: Html.H<M>, delivery: OperatorDelivery) => {
  const { code, text } = responseText(delivery);
  const took =
    delivery.lastDurationMillis === null
      ? null
      : Format.duration(delivery.lastDurationMillis);
  return h.span.children(
    code !== null && [Code(h).children(code), " "],
    h.span
      .class(cn("text-muted-foreground", code !== null && "max-md:hidden"))
      .children(text),
    took !== null &&
      h.span.class(cn("text-faint-foreground")).children(` · ${took}`),
  );
};
