/**
 * The environment's capture URL, as the Webhooks screen shows it: a URL
 * any sender can post to now, which keeps what it is sent and shows it
 * here, forwarding and verifying nothing. Its source is chosen from
 * routing by the routing context's rule (`CaptureSource.suggest`), which
 * `dh inbox` uses too, so the two give the same URL, and one routing
 * connects or verifies is never offered.
 *
 * It is drawn only from a routing read for this environment and an ingest
 * address the API gave: while either is loading, a quiet placeholder of
 * the same size; when either failed, a word saying so, and never a URL
 * missing its host or chosen from routing that could not be read.
 *
 * Its badge says what it is not: **Capture only**, with why behind it.
 * `captureCommands` gives the `curl` that sends it a JSON body and one
 * that sends text, for the empty list, and `dh inbox`.
 */
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import * as CaptureSource from "@durablehooks/routing/domain/CaptureSource";
import type { Html } from "@effect/ui/html";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { BadgeTip } from "#ui/tooltip";
import * as Curl from "../domain/Curl.ts";
import { CopyButton } from "./CopyButton.ts";

/** The capture URL, as far as it is known. */
export type Capture =
  | { readonly _tag: "Ready"; readonly url: string; readonly source: string }
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Unavailable" };

/**
 * The capture URL from where the environment's webhooks are sent (`null`
 * when the API has not said, or the environment is not found) and the
 * routing read for it.
 */
export const captureOf = (
  base: string | null,
  routing: AsyncResult.AsyncResult<AppliedRouting, unknown>,
): Capture => {
  if (AsyncResult.isFailure(routing)) return { _tag: "Unavailable" };
  if (base === null) return { _tag: "Unavailable" };
  if (!AsyncResult.isSuccess(routing)) return { _tag: "Loading" };
  const source = CaptureSource.suggest(routing.value.definition);
  return { _tag: "Ready", url: CaptureSource.urlOf(base, source), source };
};

/** The tooltip of **Capture only**. */
export const captureTip =
  "Kept and shown here. Not forwarded to a handler or verified until you connect it";

/** A JSON event and a line of text, posted to the capture URL. */
export const captureCommands = (url: string) => ({
  json: Curl.command(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: new TextEncoder().encode('{"type":"order.created","id":"ord_123"}'),
  }),
  text: Curl.command(url, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: new TextEncoder().encode("hello from curl"),
  }),
});

/** The URL, framed, with its copy button and its badge. */
export const CaptureAddress = <M>(
  h: Html.H<M>,
  capture: Capture,
  options: { readonly class?: string | undefined } = {},
) =>
  h.div
    .attr("data-slot", "capture")
    .class(
      cn(
        "flex min-w-0 items-center gap-2 max-md:w-full md:max-w-150",
        options.class,
      ),
    )
    .children(
      h.div
        .class(
          cn(
            "flex h-7.5 min-w-0 items-center gap-2 rounded-md border bg-muted pr-1 pl-2.5 text-xs max-md:flex-1",
          ),
        )
        .children(
          h.span
            .class(cn("shrink-0 text-muted-foreground"))
            .children("Capture URL"),
          capture._tag === "Ready"
            ? [
                h.code
                  .attrs({ "data-slot": "capture-url", title: capture.url })
                  .class(cn("min-w-0 truncate font-mono max-md:flex-1"))
                  .children(capture.url),
                CopyButton(h, {
                  key: "capture-copy",
                  props: { text: capture.url, label: "Copy the capture URL" },
                }),
              ]
            : capture._tag === "Loading"
              ? h.span
                  .attr("aria-hidden", "true")
                  .class(
                    cn("block h-3 w-48 rounded bg-border/70 max-md:flex-1"),
                  )
              : h.span
                  .attr("data-slot", "capture-unavailable")
                  .class(
                    cn("min-w-0 truncate text-muted-foreground max-md:flex-1"),
                  )
                  .children("Unavailable. Reload to try again."),
        ),
      capture._tag === "Ready" &&
        BadgeTip(h, {
          key: "capture-tip",
          props: { text: "Capture only", tip: captureTip, variant: "outline" },
        }),
    );
