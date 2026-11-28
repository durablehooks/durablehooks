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

type DeliveryStatus = OperatorDelivery["status"];

const tones: Readonly<Record<DeliveryStatus, Tone>> = {
  delivered: "success",
  failed: "destructive",
  pending: "warning",
};

const labels: Readonly<Record<DeliveryStatus, string>> = {
  delivered: "Delivered",
  failed: "Failed",
  pending: "Pending",
};

/** A delivery's state, as a dot and a word. */
export const DeliveryState = <M>(h: Html.H<M>, status: DeliveryStatus) =>
  Status(h).children(Dot(h, { tone: tones[status] }), labels[status]);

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
