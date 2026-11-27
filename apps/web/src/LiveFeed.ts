/**
 * The "Inspect every request" tile: invented requests arriving, one every
 * beat. Every fourth one fails once, then is retried and delivered.
 *
 * The page is rendered with the first rows already in place (`initial`),
 * so it is complete without the script. The script, the site's only one,
 * is served as a same-origin asset and then moves the feed on. It builds
 * rows with DOM calls and `textContent`, never `innerHTML`, and does
 * nothing when the reader prefers reduced motion. It is the mockup's
 * script, minus everything that served the mockup itself.
 */
import { beatSeconds, feed, type FeedItem, initialAges } from "./Content.ts";
import { escape } from "./Html.ts";

type State = "delivered" | "pending" | "failed";

/** How old a row is, as the feed says it: "now", "2s". */
const ago = (age: number): string => (age < 1 ? "now" : `${Math.round(age)}s`);

const row = (item: FeedItem, age: number, state: State): string =>
  [
    '<div class="line">',
    `<b>${escape(item.source)}</b><span class="clip mono">${escape(item.event)}</span>`,
    '<span class="spacer"></span>',
    `<span class="minidots">${`<span class="dot ${state}"></span>`.repeat(item.to)}</span>`,
    `<span class="mono faint">${ago(age)}</span>`,
    "</div>",
  ].join("");

/** The rows the page is served with, which the script starts from. */
export const initial: string = initialAges
  .flatMap((age, index) => {
    const item = feed[index % feed.length];
    return item === undefined ? [] : [row(item, age, "delivered")];
  })
  .join("");

/** The script, with the feed written into it. */
export const script = `"use strict";
(() => {
  const live = document.getElementById("live");
  if (!live || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const feed = ${JSON.stringify(feed)};
  const beat = ${JSON.stringify(beatSeconds)};
  let count = 0;
  const make = (age, state) => ({
    ...feed[count++ % feed.length],
    age,
    state,
    fresh: false,
  });
  let rows = ${JSON.stringify(initialAges)}.map((age) => make(age, "delivered"));
  const ago = (age) => (age < 1 ? "now" : Math.round(age) + "s");
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const draw = () => {
    live.replaceChildren(
      ...rows.map((row) => {
        const line = element("div", row.fresh ? "line new" : "line");
        const dots = element("span", "minidots");
        for (let i = 0; i < row.to; i++) {
          dots.append(element("span", "dot " + row.state));
        }
        line.append(
          element("b", "", row.source),
          element("span", "clip mono", row.event),
          element("span", "spacer"),
          dots,
          element("span", "mono faint", ago(row.age)),
        );
        return line;
      }),
    );
  };
  setInterval(() => {
    for (const row of rows) {
      row.age += beat;
      row.fresh = false;
    }
    const arrived = make(0, "pending");
    const stumbles = count % 4 === 0;
    arrived.fresh = true;
    rows = [arrived, ...rows].slice(0, 4);
    draw();
    const settle = (state, after) =>
      setTimeout(() => {
        arrived.state = state;
        arrived.fresh = false;
        draw();
      }, after);
    if (stumbles) settle("failed", 600);
    settle("delivered", stumbles ? 1900 : 700);
  }, beat * 1000);
})();
`;
