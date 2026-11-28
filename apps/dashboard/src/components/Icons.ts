/**
 * The dashboard's icons, drawn inline so they take the colour of the text
 * around them. The shapes are those of `docs/mockups/dashboard.html`.
 */
import type { Html } from "@effect/ui/html";

const frame = (size: number, viewBox = "0 0 16 16", width = size) => ({
  width: String(width),
  height: String(size),
  viewBox,
  fill: "none",
  stroke: "currentColor",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
  "aria-hidden": "true",
});

/** The mark: a hook. */
export const Hook = <M>(h: Html.H<M>, size = 15) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.8" })
    .children(
      h.path.attr("d", "M6 3.2v6.3a3 3 0 0 0 6 0V8.2"),
      h.circle.attrs({ cx: "6", cy: "3.2", r: "0.6", fill: "currentColor" }),
    );

/** Up and down chevrons: this opens a list to choose from. */
export const Chevrons = <M>(h: Html.H<M>, size = 14) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.5" })
    .children(h.path.attr("d", "m5 6.5 3-3 3 3M5 9.5l3 3 3-3"));

export const Down = <M>(h: Html.H<M>, size = 12) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.5" })
    .children(h.path.attr("d", "m4.5 6.5 3.5 3.5 3.5-3.5"));

export const Search = <M>(h: Html.H<M>, size = 14) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.5" })
    .children(
      h.circle.attrs({ cx: "7", cy: "7", r: "4.2" }),
      h.path.attr("d", "m10.2 10.2 3 3"),
    );

export const Copy = <M>(h: Html.H<M>, size = 14) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.4" })
    .children(
      h.rect.attrs({ x: "5.5", y: "5.5", width: "8", height: "8", rx: "1.5" }),
      h.path.attr(
        "d",
        "M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2",
      ),
    );

export const Check = <M>(h: Html.H<M>, size = 14) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.6" })
    .children(h.path.attr("d", "m3.5 8.5 3 3 6-6.5"));

/** A long arrow: a source is sent on to a destination. */
export const Arrow = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({ ...frame(16, "0 0 40 16", 40), "stroke-width": "1.4" })
    .children(h.path.attr("d", "M2 8h34m-5-4.5L36 8l-5 4.5"));

export const File = <M>(h: Html.H<M>, size = 15) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.4" })
    .children(
      h.path.attr("d", "M4 2h5l3 3v9H4z"),
      h.path.attr("d", "M9 2v3h3"),
    );

export const Plus = <M>(h: Html.H<M>, size = 14) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.6" })
    .children(h.path.attr("d", "M8 3.5v9M3.5 8h9"));
