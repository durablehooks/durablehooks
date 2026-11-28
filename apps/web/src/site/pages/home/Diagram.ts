/**
 * The hero's diagram: where webhooks come from on the left, Durablehooks
 * in the middle, where they go on the right, and a pulse travelling along
 * each wire. Blue is inbound, orange outbound.
 *
 * It is one drawing on a grid of 860 by 290, scaled to the width it is
 * given. The pulses are a dash moved along each path by the stylesheet's
 * `flow` animation, and are left out for a reader who asked for less
 * motion. A phone has no room for it and does without.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";
import type { BrandKey, IconName } from "../../Content.ts";
import { Icon } from "../../components/Icon.ts";
import { logoColour, logoId } from "../../components/Logo.ts";

type Tone = "in" | "out";

const inks: Readonly<Record<Tone, string>> = {
  in: "text-inbound",
  out: "text-outbound",
};

type Chip = { readonly label: string } & (
  | { readonly brand: BrandKey }
  | { readonly icon: IconName; readonly tone: Tone }
);

const sources: ReadonlyArray<Chip> = [
  { brand: "stripe", label: "Stripe" },
  { brand: "github", label: "GitHub" },
  { brand: "shopify", label: "Shopify" },
  { icon: "AppWindow", label: "Your app", tone: "out" },
];

const targets: ReadonlyArray<Chip> = [
  { icon: "Globe", label: "Your API", tone: "in" },
  { icon: "Terminal", label: "localhost", tone: "in" },
  { icon: "Users", label: "Your customers", tone: "out" },
  { brand: "cloudflare", label: "Cloudflare Queues" },
];

/** The height of each row of chips. */
const rows = [34, 108, 182, 256] as const;

/** The wires, into the middle and out of it, each with its direction. */
const wires: ReadonlyArray<{ readonly d: string; readonly tone: Tone }> = [
  ...rows.map((y, index) => ({
    d: `M160 ${y}C290 ${y} 270 145 392 145`,
    tone: index === 3 ? ("out" as const) : ("in" as const),
  })),
  ...rows.map((y, index) => ({
    d: `M468 145C590 145 570 ${y} 680 ${y}`,
    tone: index >= 2 ? ("out" as const) : ("in" as const),
  })),
];

/** When each wire's pulse sets off, so that they do not move as one. */
const delays = [
  undefined,
  "animation-delay-900",
  "animation-delay-1800",
  "animation-delay-2700",
  "animation-delay-1300",
  "animation-delay-2200",
  "animation-delay-3100",
  "animation-delay-4000",
] as const;

export const Diagram = <M>(h: Html.H<M>) => {
  const chip = (each: Chip, x: number, width: number, y: number) => [
    h.rect
      .attrs({
        x: String(x),
        y: String(y - 20),
        width: String(width),
        height: "40",
        rx: "20",
      })
      .class(cn("fill-background stroke-input")),
    "brand" in each
      ? h.use
          .attrs({
            href: `#${logoId(each.brand)}`,
            x: String(x + 16),
            y: String(y - 8),
            width: "16",
            height: "16",
          })
          .class(cn(logoColour(each.brand) ?? "text-foreground"))
      : Icon(h, each.icon, 16)
          .attrs({ x: String(x + 16), y: String(y - 8) })
          .class(cn(inks[each.tone])),
    h.svgText
      .attrs({ x: String(x + 42), y: String(y + 4.5) })
      .class(cn("fill-foreground text-sm font-medium"))
      .children(each.label),
  ];

  return h.svg
    .attrs({
      viewBox: "0 0 860 290",
      role: "img",
      "aria-label":
        "Webhooks from Stripe, GitHub, Shopify and your app pass through Durablehooks to your API, localhost, your customers and Cloudflare Queues",
    })
    .class(cn("mt-11 block h-auto w-full max-w-215 max-sm:hidden"))
    .children(
      h.defs.children(
        h.linearGradient
          .attrs({ id: "hub-fill", x1: "0", y1: "0", x2: "1", y2: "1" })
          .children(
            h.stop
              .attrs({ offset: "0", "stop-color": "currentColor" })
              .class(cn("text-inbound-from")),
            h.stop
              .attrs({ offset: "0.4", "stop-color": "currentColor" })
              .class(cn("text-inbound-to")),
            h.stop
              .attrs({ offset: "0.7", "stop-color": "currentColor" })
              .class(cn("text-outbound-to")),
            h.stop
              .attrs({ offset: "1", "stop-color": "currentColor" })
              .class(cn("text-outbound-from")),
          ),
      ),
      wires.map((wire, index) =>
        h.path
          .key(`wire-${index}`)
          .attrs({
            d: wire.d,
            fill: "none",
            "stroke-width": "1.3",
            "data-slot": "wire",
          })
          .class(cn("stroke-current/35", inks[wire.tone])),
      ),
      wires.map((wire, index) =>
        h.path
          .key(`flow-${index}`)
          .attrs({
            d: wire.d,
            fill: "none",
            "stroke-width": "2.4",
            "stroke-linecap": "round",
            // One dash of 18 on a path no longer than 460, started out of
            // sight: the animation brings the offset to nothing.
            "stroke-dasharray": "18 460",
            "stroke-dashoffset": "478",
            "data-slot": "flow",
          })
          .class(
            cn(
              "animate-flow stroke-current motion-reduce:hidden",
              inks[wire.tone],
              delays[index],
            ),
          ),
      ),
      sources.flatMap((each, index) => chip(each, 10, 150, rows[index] ?? 0)),
      targets.flatMap((each, index) => chip(each, 680, 170, rows[index] ?? 0)),
      // The middle: a glow, a ring of both directions' colours, and the mark.
      h.rect
        .attrs({
          x: "388",
          y: "103",
          width: "84",
          height: "84",
          rx: "24",
          fill: "url(#hub-fill)",
        })
        .class(cn("opacity-60 blur-lg")),
      h.rect.attrs({
        x: "390",
        y: "105",
        width: "80",
        height: "80",
        rx: "22",
        fill: "url(#hub-fill)",
      }),
      h.rect
        .attrs({ x: "392", y: "107", width: "76", height: "76", rx: "20" })
        .class(cn("fill-primary")),
      Icons.Hook(h, 36)
        .attrs({ x: "412", y: "127" })
        .class(cn("text-primary-foreground")),
      h.svgText
        .attrs({ x: "430", y: "210", "text-anchor": "middle" })
        .class(cn("fill-faint-foreground font-mono text-2xs"))
        .children("stored · queued · retried"),
    );
};
