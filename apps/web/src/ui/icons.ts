/**
 * The icons, drawn inline so they take the colour of the text around them.
 * The first group are the dashboard's own, from
 * `docs/mockups/dashboard.html`; the rest are Lucide's (see below).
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

/** A cross: this did not pass. */
export const Cross = <M>(h: Html.H<M>, size = 14) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.6" })
    .children(h.path.attr("d", "m4.5 4.5 7 7m0-7-7 7"));

/** An eye: this shows what is hidden. */
export const Eye = <M>(h: Html.H<M>, size = 14) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.4" })
    .children(
      h.path.attr(
        "d",
        "M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8Z",
      ),
      h.circle.attrs({ cx: "8", cy: "8", r: "2" }),
    );

/** A flask: a test, sent to try something, not the real thing. */
export const Flask = <M>(h: Html.H<M>, size = 14) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.4" })
    .children(
      h.path.attr(
        "d",
        "M6 2.5h4M6.5 2.5v4L3 12.6a.9.9 0 0 0 .8 1.4h8.4a.9.9 0 0 0 .8-1.4L9.5 6.5v-4",
      ),
      h.path.attr("d", "M4.6 10h6.8"),
    );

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

/** A short arrow, for a line of text: this goes to that. */
export const ShortArrow = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({ ...frame(16, "0 0 22 16", 22), "stroke-width": "1.4" })
    .children(h.path.attr("d", "M2 8h17m-5-4.5L19 8l-5 4.5"));

/** Send it again. */
export const Replay = <M>(h: Html.H<M>, size = 12) =>
  h.svg
    .attrs({ ...frame(size), "stroke-width": "1.5" })
    .children(
      h.path.attr("d", "M2.8 8a5.2 5.2 0 1 0 1.6-3.8"),
      h.path.attr("d", "M2.6 2.4v2.9h2.9"),
    );

// ---- Lucide ----
// The icons below are Lucide's (https://lucide.dev, ISC licence, copyright
// Lucide Contributors), unchanged: drawn on a 24-unit grid with a stroke of
// two units, where the ones above are drawn on 16.

const lucide = (size: number) => ({
  ...frame(size, "0 0 24 24"),
  "stroke-width": "2",
});

/** A warning: something needs a person. */
export const TriangleAlert = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr(
        "d",
        "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3",
      ),
      h.path.attr("d", "M12 9v4"),
      h.path.attr("d", "M12 17h.01"),
    );

/** Two paths out of one: a source sent on to several destinations. */
export const Split = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M16 3h5v5"),
      h.path.attr("d", "M8 3H3v5"),
      h.path.attr("d", "M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3"),
      h.path.attr("d", "m15 9 6-6"),
    );

export const Filter = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.polygon.attr("points", "22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"),
    );

export const ShieldCheck = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr(
        "d",
        "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
      ),
      h.path.attr("d", "m9 12 2 2 4-4"),
    );

export const Signature = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr(
        "d",
        "m21 17-2.156-1.868A.5.5 0 0 0 18 15.5v.5a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1c0-2.545-3.991-3.97-8.5-4a1 1 0 0 0 0 5c4.153 0 4.745-11.295 5.708-13.5a2.5 2.5 0 1 1 3.31 3.284",
      ),
      h.path.attr("d", "M3 21h18"),
    );

export const Building = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"),
      h.path.attr("d", "M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"),
      h.path.attr("d", "M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"),
      h.path.attr("d", "M10 6h4"),
      h.path.attr("d", "M10 10h4"),
      h.path.attr("d", "M10 14h4"),
      h.path.attr("d", "M10 18h4"),
    );

export const Users = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"),
      h.circle.attrs({ cx: "9", cy: "7", r: "4" }),
      h.path.attr("d", "M22 21v-2a4 4 0 0 0-3-3.87"),
      h.path.attr("d", "M16 3.13a4 4 0 0 1 0 7.75"),
    );

export const Tags = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "m15 5 6.3 6.3a2.4 2.4 0 0 1 0 3.4L17 19"),
      h.path.attr(
        "d",
        "M9.586 5.586A2 2 0 0 0 8.172 5H3a1 1 0 0 0-1 1v5.172a2 2 0 0 0 .586 1.414L8.29 18.29a2.426 2.426 0 0 0 3.42 0l3.58-3.58a2.426 2.426 0 0 0 0-3.42z",
      ),
      h.circle.attrs({ cx: "6.5", cy: "9.5", r: ".5", fill: "currentColor" }),
    );

export const Refresh = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"),
      h.path.attr("d", "M21 3v5h-5"),
      h.path.attr("d", "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"),
      h.path.attr("d", "M8 16H3v5"),
    );

export const History = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"),
      h.path.attr("d", "M3 3v5h5"),
      h.path.attr("d", "M12 7v5l4 2"),
    );

export const ScanSearch = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M3 7V5a2 2 0 0 1 2-2h2"),
      h.path.attr("d", "M17 3h2a2 2 0 0 1 2 2v2"),
      h.path.attr("d", "M21 17v2a2 2 0 0 1-2 2h-2"),
      h.path.attr("d", "M7 21H5a2 2 0 0 1-2-2v-2"),
      h.circle.attrs({ cx: "12", cy: "12", r: "3" }),
      h.path.attr("d", "m16 16-1.9-1.9"),
    );

export const Gauge = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "m12 14 4-4"),
      h.path.attr("d", "M3.34 19a10 10 0 1 1 17.32 0"),
    );

export const BellRing = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"),
      h.path.attr("d", "M10.3 21a1.94 1.94 0 0 0 3.4 0"),
      h.path.attr("d", "M4 2C2.8 3.7 2 5.7 2 8"),
      h.path.attr("d", "M22 8c0-2.3-.8-4.3-2-6"),
    );

export const ChartGantt = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M10 6h8"),
      h.path.attr("d", "M12 16h6"),
      h.path.attr("d", "M3 3v16a2 2 0 0 0 2 2h16"),
      h.path.attr("d", "M8 11h7"),
    );

export const Terminal = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(h.polyline.attr("points", "4 17 10 11 4 5"), h.line.attrs({}));

export const FileCode = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4"),
      h.path.attr("d", "M14 2v4a2 2 0 0 0 2 2h4"),
      h.path.attr("d", "m5 12-3 3 3 3"),
      h.path.attr("d", "m9 18 3-3-3-3"),
    );

export const Braces = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr(
        "d",
        "M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1",
      ),
      h.path.attr(
        "d",
        "M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1",
      ),
    );

export const AppWindow = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.rect.attrs({ x: "2", y: "4", width: "20", height: "16", rx: "2" }),
      h.path.attr("d", "M10 4v4"),
      h.path.attr("d", "M2 8h20"),
      h.path.attr("d", "M6 4v4"),
    );

/** Coming in. */
export const ArrowDownLeft = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(h.path.attr("d", "M17 7 7 17"), h.path.attr("d", "M17 17H7V7"));

/** Going out. */
export const ArrowUpRight = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(h.path.attr("d", "M7 7h10v10"), h.path.attr("d", "M7 17 17 7"));

/** Both ways. */
export const ArrowLeftRight = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M8 3 4 7l4 4"),
      h.path.attr("d", "M4 7h16"),
      h.path.attr("d", "m16 21 4-4-4-4"),
      h.path.attr("d", "M20 17H4"),
    );

export const Globe = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.circle.attrs({ cx: "12", cy: "12", r: "10" }),
      h.path.attr("d", "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"),
      h.path.attr("d", "M2 12h20"),
    );

export const Mail = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.rect.attrs({ width: "20", height: "16", x: "2", y: "4", rx: "2" }),
      h.path.attr("d", "m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"),
    );

export const Webhook = <M>(h: Html.H<M>, size = 17) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr(
        "d",
        "M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2",
      ),
      h.path.attr(
        "d",
        "m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06",
      ),
      h.path.attr(
        "d",
        "m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8",
      ),
    );

// The sidebar's screens.

/** Lucide's circle-play: where a new environment starts. */
export const CirclePlay = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.circle.attrs({ cx: "12", cy: "12", r: "10" }),
      h.path.attr("d", "M10 8l6 4-6 4z"),
    );

export const LayoutDashboard = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.rect.attrs({ width: "7", height: "9", x: "3", y: "3", rx: "1" }),
      h.rect.attrs({ width: "7", height: "5", x: "14", y: "3", rx: "1" }),
      h.rect.attrs({ width: "7", height: "9", x: "14", y: "12", rx: "1" }),
      h.rect.attrs({ width: "7", height: "5", x: "3", y: "16", rx: "1" }),
    );

export const Inbox = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.polyline.attr("points", "22 12 16 12 14 15 10 15 8 12 2 12"),
      h.path.attr(
        "d",
        "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
      ),
    );

export const Send = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr(
        "d",
        "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z",
      ),
      h.path.attr("d", "m21.854 2.147-10.94 10.939"),
    );

export const Route = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.circle.attrs({ cx: "6", cy: "19", r: "3" }),
      h.path.attr("d", "M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"),
      h.circle.attrs({ cx: "18", cy: "5", r: "3" }),
    );

export const SlidersHorizontal = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr(
        "d",
        "M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4",
      ),
    );

export const BookOpen = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M12 7v14"),
      h.path.attr(
        "d",
        "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z",
      ),
    );

/** A bookmark: a list as someone saved it. */
export const Bookmark = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"),
    );

/** Three dots in a row: more to do with this. */
export const Ellipsis = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.circle.attrs({ cx: "12", cy: "12", r: "1" }),
      h.circle.attrs({ cx: "19", cy: "12", r: "1" }),
      h.circle.attrs({ cx: "5", cy: "12", r: "1" }),
    );

/** Three lines: this opens a menu of where to go. */
export const Menu = <M>(h: Html.H<M>, size = 18) =>
  h.svg
    .attrs(lucide(size))
    .children(h.path.attr("d", "M4 5h16M4 12h16M4 19h16"));

/** A cross on Lucide's grid, the size of `Menu`: this closes what it opened. */
export const X = <M>(h: Html.H<M>, size = 18) =>
  h.svg.attrs(lucide(size)).children(h.path.attr("d", "M18 6 6 18M6 6l12 12"));

/** A box with an arrow out of it: open this on a page of its own. */
export const ExternalLink = <M>(h: Html.H<M>, size = 15) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M15 3h6v6"),
      h.path.attr("d", "M10 14 21 3"),
      h.path.attr(
        "d",
        "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
      ),
    );

// The control plane's screens.

/** Someone added: who may create an account. */
export const UserPlus = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"),
      h.circle.attrs({ cx: "9", cy: "7", r: "4" }),
      h.path.attr("d", "M19 8v6M22 11h-6"),
    );

/** A person behind a shield: who may act across tenants. */
export const ShieldUser = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr(
        "d",
        "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
      ),
      h.path.attr("d", "M6.376 18.91a6 6 0 0 1 11.249.003"),
      h.circle.attrs({ cx: "12", cy: "11", r: "4" }),
    );

/** A key. */
export const KeyRound = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr(
        "d",
        "M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z",
      ),
      h.circle.attrs({ cx: "16.5", cy: "7.5", r: ".5", fill: "currentColor" }),
    );

/** A bird: the canary. */
export const Bird = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M16 7h.01"),
      h.path.attr("d", "M3.4 18H12a8 8 0 0 0 8-8V7a4 4 0 0 0-7.28-2.3L2 20"),
      h.path.attr("d", "m20 7 2 .5-2 .5"),
      h.path.attr("d", "M10 18v3"),
      h.path.attr("d", "M14 17.75V21"),
      h.path.attr("d", "M7 18a6 6 0 0 0 3.84-10.61"),
    );

// What explains, and what is explained.

/** A circled i: there is more to know here, in a tooltip. */
export const Info = <M>(h: Html.H<M>, size = 14) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.circle.attrs({ cx: "12", cy: "12", r: "10" }),
      h.path.attr("d", "M12 16v-4"),
      h.path.attr("d", "M12 8h.01"),
    );

/** A keyboard: the keys a list answers to. */
export const Keyboard = <M>(h: Html.H<M>, size = 16) =>
  h.svg
    .attrs(lucide(size))
    .children(
      h.path.attr("d", "M10 8h.01"),
      h.path.attr("d", "M12 12h.01"),
      h.path.attr("d", "M14 8h.01"),
      h.path.attr("d", "M16 12h.01"),
      h.path.attr("d", "M18 8h.01"),
      h.path.attr("d", "M6 8h.01"),
      h.path.attr("d", "M7 16h10"),
      h.path.attr("d", "M8 12h.01"),
      h.rect.attrs({ width: "20", height: "16", x: "2", y: "4", rx: "2" }),
    );
