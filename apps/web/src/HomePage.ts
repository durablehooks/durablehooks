/**
 * The home page, `/`: the Home screen of `docs/mockups/marketing.html`,
 * section for section and word for word. The sections whose content will
 * change (logos, tiles, channels) are laid out from `Content.ts`; the rest
 * is markup here, as in the mockup.
 *
 * Every `style=` the mockup used is a class (see `Stylesheet.ts`), and its
 * decorative buttons inside the product pictures are spans, so they are not
 * focusable things that do nothing.
 */
import * as Assets from "./Assets.ts";
import {
  both,
  brands,
  destinations,
  type FeatureBand,
  type IconId,
  type Line,
  type Mark,
  type Part,
  providers,
  receive,
  send,
  type Tile,
} from "./Content.ts";
import { escape, icon } from "./Html.ts";
import * as Layout from "./Layout.ts";
import type { Links } from "./Links.ts";
import * as LiveFeed from "./LiveFeed.ts";

const sprite = Assets.sprite.path;
const use = (id: IconId, size: number, className?: string) =>
  icon(sprite, id, className === undefined ? { size } : { size, className });

/** A mark's icon and its name. */
const markOf = (
  mark: Mark,
): { readonly id: IconId; readonly label: string; readonly colour?: string } =>
  "brand" in mark
    ? {
        id: `l-${mark.brand}`,
        label: mark.label ?? brands[mark.brand].name,
        ...(brands[mark.brand].colour !== undefined
          ? { colour: `c-${mark.brand}` }
          : {}),
      }
    : {
        id: mark.icon,
        label: mark.label,
        ...(mark.colour === undefined ? {} : { colour: `c-${mark.colour}` }),
      };

const part = (piece: Part): string => {
  switch (piece._) {
    case "bold":
      return `<b>${escape(piece.text)}</b>`;
    case "text":
      return escape(piece.text);
    case "clip":
      return `<span class="clip${piece.mono ? " mono" : ""}">${escape(piece.text)}</span>`;
    case "faint":
      return `<span class="${piece.mono ? "mono " : ""}faint">${escape(piece.text)}</span>`;
    case "tag":
      return `<span class="tag${piece.mono ? " mono" : ""}">${escape(piece.text)}</span>`;
    case "dot":
      return `<span class="dot ${piece.state}"></span>`;
    case "arrow":
      return icon(sprite, "i-arrow", { size: 16, width: 22 });
    case "spacer":
      return '<span class="spacer"></span>';
    case "button":
      return `<span class="btn${piece.primary ? " primary" : ""} sm">${
        piece.icon === undefined ? "" : use(piece.icon, 12, "c-inherit")
      }${escape(piece.text)}</span>`;
    case "label":
      return `<span class="lab">${escape(piece.text)}</span>`;
    case "bar":
      return `<i class="bar t${piece.step}"></i>`;
    case "marks":
      return `<span class="mini">${piece.marks
        .map((mark) => {
          const { id, label, colour } = markOf(mark);
          return icon(sprite, id, {
            size: 15,
            label,
            ...(colour === undefined ? {} : { className: colour }),
          });
        })
        .join("")}</span>`;
  }
};

const line = (each: Line): string =>
  `<div class="line${each.off ? " off" : ""}">${each.parts.map(part).join("")}</div>`;

const tile = (direction: FeatureBand["direction"]) => (each: Tile) => {
  const preview =
    each.preview._ === "live"
      ? `<div class="ui" id="live" role="img" aria-label="Requests arriving">${LiveFeed.initial}</div>`
      : `<div class="ui">${each.preview.lines.map(line).join("")}</div>`;
  return `<div class="ft">
          <span class="ic ${direction}">${use(each.icon, 17)}</span>
          <h3>${escape(each.title)}</h3>
          <p>${escape(each.body)}</p>
          ${preview}
        </div>`;
};

/** A band's heading and its grid of tiles; `after` follows the grid. */
const band = (each: FeatureBand, after = ""): string => `<section class="band"${
  each.id === undefined ? "" : ` id="${escape(each.id)}"`
} aria-labelledby="${escape(each.id ?? each.direction)}-heading">
    <div class="wrap">
      <div class="kicker ${each.direction}">${use(each.kicker.icon, 13)}${escape(each.kicker.text)}</div>
      <h2 id="${escape(each.id ?? each.direction)}-heading">${escape(each.heading)}</h2>
      <p class="lede tight">${escape(each.lede)}</p>
      <div class="grid6">
        ${each.tiles.map(tile(each.direction)).join("\n        ")}
      </div>${after}
    </div>
  </section>`;

// ---- The hero's diagram: sources, the gateway, destinations ----

interface Chip {
  readonly mark: IconId;
  readonly label: string;
  /** `in` or `out` for an icon, `c-<brand>` for a logo, none for plain. */
  readonly colour?: string;
}

const sources: ReadonlyArray<Chip> = [
  { mark: "l-stripe", label: "Stripe", colour: "c-stripe" },
  { mark: "l-github", label: "GitHub" },
  { mark: "l-shopify", label: "Shopify", colour: "c-shopify" },
  { mark: "u-app-window", label: "Your app", colour: "out" },
];
const targets: ReadonlyArray<Chip> = [
  { mark: "u-globe", label: "Your API", colour: "in" },
  { mark: "u-terminal", label: "localhost", colour: "in" },
  { mark: "u-users", label: "Your customers", colour: "out" },
  { mark: "l-cloudflare", label: "Cloudflare Queues", colour: "c-cloudflare" },
];
const rows = [34, 108, 182, 256] as const;
const wires: ReadonlyArray<{ readonly d: string; readonly tone: string }> = [
  ...rows.map((y, index) => ({
    d: `M160 ${y}C290 ${y} 270 145 392 145`,
    tone: index === 3 ? "out" : "in",
  })),
  ...rows.map((y, index) => ({
    d: `M468 145C590 145 570 ${y} 680 ${y}`,
    tone: index >= 2 ? "out" : "in",
  })),
];

const chip = (each: Chip, x: number, width: number, y: number): string => {
  const colour = each.colour === undefined ? "" : ` class="${each.colour}"`;
  return `<rect class="chip" x="${x}" y="${y - 20}" width="${width}" height="40" rx="20" />
        <use href="${sprite}#${each.mark}" x="${x + 16}" y="${y - 8}" width="16" height="16"${colour} />
        <text x="${x + 42}" y="${y + 4.5}">${escape(each.label)}</text>`;
};

const diagram = `<svg class="dia" viewBox="0 0 860 290" role="img" aria-label="Webhooks from Stripe, GitHub, Shopify and your app pass through Durablehooks to your API, localhost, your customers and Cloudflare Queues">
        <defs>
          <linearGradient id="g-hub" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#3291ff" />
            <stop offset="0.5" stop-color="#b02fc2" />
            <stop offset="1" stop-color="#ff7a18" />
          </linearGradient>
          <filter id="f-glow" x="-80%" y="-80%" width="260%" height="260%">
            <feGaussianBlur stdDeviation="16" />
          </filter>
        </defs>
        ${wires.map((wire) => `<path class="wire ${wire.tone}" d="${wire.d}" />`).join("\n        ")}
        ${wires.map((wire, index) => `<path class="flow ${wire.tone} d${index + 1}" d="${wire.d}" />`).join("\n        ")}
        ${sources.map((each, index) => chip(each, 10, 150, rows[index] ?? 0)).join("\n        ")}
        ${targets.map((each, index) => chip(each, 680, 170, rows[index] ?? 0)).join("\n        ")}
        <rect x="388" y="103" width="84" height="84" rx="24" fill="url(#g-hub)" filter="url(#f-glow)" opacity="0.6" />
        <rect x="390" y="105" width="80" height="80" rx="22" fill="url(#g-hub)" />
        <rect class="hub" x="392" y="107" width="76" height="76" rx="20" />
        <use class="hubicon" href="${sprite}#i-hook" x="412" y="127" width="36" height="36" />
        <text class="cap" x="430" y="210" text-anchor="middle">stored · queued · retried</text>
      </svg>`;

// ---- The sections ----

const hero = (links: Links) => `<div class="hero">
    <div class="wrap">
      <h1><span class="gin">Receive</span> and <span class="gout">send</span> webhooks, reliably</h1>
      <p>Open-source webhook infrastructure on Cloudflare, for the webhooks you receive and the ones you send your customers.</p>
      <div class="cta">
        <a class="btn primary lg" href="${escape(links.signUp)}">Start for free</a>
        <a class="btn lg" href="${escape(links.docs)}">Read docs</a>
      </div>
      <div class="fine">Free to start. No credit card required.</div>
      ${diagram}
    </div>
  </div>`;

const logos = `<div class="logos">
    <div class="wrap">
      <small>Works with every provider</small>
      <div class="logorow">
        ${providers
          .map((key) => {
            const className =
              brands[key].colour !== undefined ? `c-${key}` : undefined;
            return `<span class="lg">${use(`l-${key}`, 17, className)}${escape(brands[key].name)}</span>`;
          })
          .join("\n        ")}
      </div>
    </div>
  </div>`;

const channels = `
      <div class="chan">
        <b>Deliver to</b>
        ${destinations
          .map((mark) => {
            const { id, label, colour } = markOf(mark);
            return `<span class="pill">${use(id, 15, colour)}${escape(label)}</span>`;
          })
          .join("\n        ")}
      </div>`;

const portal = `
      <div class="portal">
        <div class="psay">
          <span class="ic out">${use("u-app-window", 17)}</span>
          <h3>A portal for your customers</h3>
          <p>Embed it in your app. Customers add endpoints, choose events, read logs and replay failures themselves.</p>
          <ul class="ticks">
            <li><span class="dot delivered"></span>Embed it, or send a link</li>
            <li><span class="dot delivered"></span>Your logo, colours and domain</li>
            <li><span class="dot delivered"></span>Fewer tickets about missing webhooks</li>
          </ul>
        </div>
        <div class="pshot" role="img" aria-label="A customer's webhook settings in your app: their endpoints and recent deliveries, with a failed one to replay">
          <div class="pframe">
            <div class="host">yourapp.com <span>/</span> Settings <span>/</span> <b>Webhooks</b></div>
            <div class="phead"><b>Endpoints</b><span class="spacer"></span><span class="btn primary sm">Add endpoint</span></div>
            <div class="line"><span class="dot delivered"></span><span class="clip mono">https://hooks.globex.com/yourapp</span><span class="spacer"></span><span class="tag mono">invoice.*</span></div>
            <div class="line"><span class="dot failed"></span><span class="clip mono">https://ops.globex.com/events</span><span class="spacer"></span><span class="tag">all events</span></div>
            <div class="phead"><b>Recent deliveries</b></div>
            <div class="line"><span class="dot delivered"></span><span class="clip mono">invoice.paid</span><span class="spacer"></span><span class="mono faint">200 · 2s ago</span></div>
            <div class="line"><span class="dot failed"></span><span class="clip mono">user.created</span><span class="spacer"></span><span class="mono faint">503</span><span class="btn sm">Replay</span></div>
          </div>
        </div>
      </div>`;

const tools = (
  links: Links,
) => `<section class="band" aria-labelledby="tools-heading">
    <div class="wrap">
      <h2 id="tools-heading">Tools for the way you work</h2>
      <p class="lede tight">Test locally, keep routing in your repo, send from your code.</p>
      <div class="tools">
        <div class="card tool">
          <div class="say">
            <span class="ic tool">${use("u-terminal", 17)}</span>
            <h3>CLI</h3>
            <p>Forward live webhooks to localhost.</p>
            <a class="more" href="${escape(links.cli)}">Install the CLI</a>
          </div>
          <pre><span class="p">$</span> dh listen 3000
<span class="o">stripe  invoice.paid  <span class="s">200</span>  41 ms
github  push          <span class="s">200</span>  18 ms</span></pre>
        </div>
        <div class="card tool">
          <div class="say">
            <span class="ic tool">${use("u-file-code-2", 17)}</span>
            <h3>Config as code</h3>
            <p>Routing in one TypeScript file, applied from CI.</p>
            <a class="more" href="${escape(links.config)}">See the config</a>
          </div>
          <pre>connections: [
  { source: <span class="s">"stripe"</span>, destination: <span class="s">"api"</span> },
  { source: <span class="s">"github"</span>, destination: <span class="s">"deploy"</span> },
]</pre>
        </div>
        <div class="card tool">
          <div class="say">
            <span class="ic tool">${use("u-braces", 17)}</span>
            <h3>API</h3>
            <p>Send an event with one request.</p>
            <a class="more" href="${escape(links.apiReference)}">API reference</a>
          </div>
          <pre><span class="p">POST</span> /api/events
<span class="o">{ "type": <span class="s">"invoice.paid"</span>,
  "customer": <span class="s">"acme"</span>,
  "data": { "amount": <span class="n">4900</span> } }</span></pre>
        </div>
      </div>
    </div>
  </section>`;

const production = `<section class="band" aria-labelledby="production-heading">
    <div class="wrap">
      <h2 id="production-heading">Ready for real traffic</h2>
      <p class="lede tight">Built on Cloudflare Workers and Durable Objects.</p>
      <div class="duo">
        <div class="card">
          <h3>${use("l-cloudflare", 22, "c-cloudflare")}Dependable at the edge</h3>
          <p>Every webhook is written to durable storage before it is acknowledged.</p>
          <ul class="ticks">
            <li><span class="dot delivered"></span>Accepts webhooks while your app is down</li>
            <li><span class="dot delivered"></span>Isolated storage for every environment</li>
            <li><span class="dot delivered"></span>At-least-once delivery</li>
          </ul>
        </div>
        <div class="card">
          <h3>${use("l-github", 20)}Open source</h3>
          <p>Apache-2.0. Use our cloud, or deploy to your own Cloudflare account.</p>
          <ul class="ticks">
            <li><span class="dot delivered"></span>Self-host with one command</li>
            <li><span class="dot delivered"></span>The same dashboard, API and CLI</li>
            <li><span class="dot delivered"></span>No lock-in</li>
          </ul>
        </div>
      </div>
    </div>
  </section>`;

const closing = (
  links: Links,
) => `<section class="band close" aria-labelledby="close-heading">
    <div class="wrap">
      <div class="banner">
        <div>
          <h2 id="close-heading">Get your first webhook through in minutes</h2>
          <p>Free to start. No credit card required.</p>
        </div>
        <span class="spacer"></span>
        <div class="cta">
          <a class="btn primary lg" href="${escape(links.signUp)}">Start for free</a>
          <a class="btn lg" href="${escape(links.pricing)}">View pricing</a>
        </div>
      </div>
    </div>
  </section>`;

/** The whole page. */
export const render = (links: Links): string =>
  Layout.document(links, {
    title: "Durablehooks: receive and send webhooks, reliably",
    description:
      "Open-source webhook infrastructure on Cloudflare, for the webhooks you receive and the ones you send your customers.",
    script: true,
    main: [
      hero(links),
      logos,
      band(receive),
      band(send, `${channels}${portal}`),
      band(both),
      tools(links),
      production,
      closing(links),
    ].join("\n  "),
  });
