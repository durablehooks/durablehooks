/**
 * The parts of the site that will change, as typed data in one place: the
 * header's links, the providers and channels shown by their logos, the
 * feature tiles, and the pricing plans. The pages under `pages/` lay this
 * out; edit it here, not in their markup.
 *
 * The copy began as the owner's, from `docs/mockups/marketing.html`. It
 * claims only what the product does today, checked against the code:
 * search engines and answer engines repeat a page's claims as fact, so a
 * feature is added here when it ships, never before. Every price and limit
 * in `plans` is a placeholder: none is decided.
 *
 * Nothing here is markup. A link is named by its key in `Links.ts`, which
 * holds the addresses; an icon by its name in `components/Icon.ts`, which
 * holds the drawings; a brand by its key, whose logo is in `Logos.ts` and
 * whose colour is a token.
 */
import type { LinkName } from "./Links.ts";

/** An icon the site draws. `components/Icon.ts` has a drawing for each. */
export type IconName =
  | "AppWindow"
  | "ArrowDownLeft"
  | "ArrowUpRight"
  | "BellRing"
  | "Braces"
  | "Building"
  | "ChartGantt"
  | "FileCode"
  | "Globe"
  | "History"
  | "Mail"
  | "Refresh"
  | "Replay"
  | "ScanSearch"
  | "Search"
  | "ShieldCheck"
  | "Signature"
  | "Split"
  | "Terminal";

/** A brand the site names. Its logo is in `Logos.ts`, under the same key. */
export interface Brand {
  readonly name: string;
}

const brandList = {
  stripe: { name: "Stripe" },
  github: { name: "GitHub" },
  shopify: { name: "Shopify" },
  clerk: { name: "Clerk" },
  twilio: { name: "Twilio" },
  linear: { name: "Linear" },
  resend: { name: "Resend" },
  slack: { name: "Slack" },
  discord: { name: "Discord" },
  vercel: { name: "Vercel" },
  supabase: { name: "Supabase" },
  hubspot: { name: "HubSpot" },
  gitlab: { name: "GitLab" },
  zoom: { name: "Zoom" },
  paypal: { name: "PayPal" },
  twitch: { name: "Twitch" },
  cloudflare: { name: "Cloudflare" },
} as const satisfies Record<string, Brand>;

export type BrandKey = keyof typeof brandList;

export const brands: Readonly<Record<BrandKey, Brand>> = brandList;

/** Something shown by its mark: a brand's logo, or an icon with a label. */
export type Mark =
  | { readonly brand: BrandKey; readonly label?: string }
  | { readonly icon: IconName; readonly label: string };

/** The site header's links, in order. */
export interface NavItem {
  readonly label: string;
  readonly link: LinkName;
  /**
   * Moved into the header's menu below `md`, where the bar has no room
   * for it. Every link is in the menu below `sm`, where the bar has none.
   */
  readonly optional?: boolean;
}

export const nav: ReadonlyArray<NavItem> = [
  { label: "Receive", link: "receive" },
  { label: "Deliver", link: "deliver" },
  { label: "Pricing", link: "pricing" },
  { label: "Docs", link: "docs", optional: true },
  { label: "GitHub", link: "github", optional: true },
];

/** A link drawn as a button or a link: what it says, and where it leads. */
export interface Action {
  readonly label: string;
  readonly link: LinkName;
}

/** The header's two ways in, after its links. */
export const headerActions = {
  signIn: { label: "Sign in", link: "signIn" },
  signUp: { label: "Get started", link: "signUp" },
} as const satisfies Record<string, Action>;

/** The footer's line, after the mark. */
export const footerTagline = "Webhooks on Durable Objects.";

/** The footer's links, after its tagline. */
export const footerLinks: ReadonlyArray<NavItem> = [
  { label: "Pricing", link: "pricing" },
  { label: "Docs", link: "docs" },
  { label: "GitHub", link: "github" },
  { label: "Apache-2.0", link: "licence" },
];

// ---- Home page ----

/** What Durablehooks is, in one line: under the headline, and the page's description. */
export const tagline =
  "Open-source webhook infrastructure on Cloudflare. Store every webhook you receive, check the provider's signature, and deliver it to your app.";

/** The home page's title and description, for a browser and a search engine. */
export const homeHead = {
  title: "Durablehooks: receive and deliver webhooks, reliably",
  description: tagline,
} as const;

/** The invitation to start, on the hero, the closing band and the Free plan. */
export const startFree: Action = { label: "Start for free", link: "signUp" };

/** What starting costs, under each invitation to start. */
export const startFreeNote = "Free to start. No credit card required.";

/**
 * The top of the home page. The headline's two verbs are each filled with
 * their direction's gradient: blue for what arrives, orange for what is
 * delivered on to your app.
 */
export const hero = {
  headline: {
    receive: "Receive",
    between: " and ",
    deliver: "deliver",
    after: " webhooks, reliably",
  },
  lede: tagline,
  start: startFree,
  docs: { label: "Read docs", link: "docs" } satisfies Action,
  note: startFreeNote,
} as const;

/** The heading over the row of providers' logos. */
export const providersHeading = "Works with every provider";

/**
 * One piece of a code sample: plain text, or text drawn as a string, a
 * number or punctuation, or a run of a command's output, drawn fainter.
 */
export type CodePart =
  | string
  | { readonly _: "string"; readonly text: string }
  | { readonly _: "number"; readonly text: string }
  | { readonly _: "punctuation"; readonly text: string }
  | { readonly _: "output"; readonly parts: ReadonlyArray<CodePart> };

export interface ToolCard {
  readonly icon: IconName;
  readonly title: string;
  readonly body: string;
  readonly more: Action;
  readonly code: ReadonlyArray<CodePart>;
}

const str = (value: string): CodePart => ({ _: "string", text: value });
const punctuation = (value: string): CodePart => ({
  _: "punctuation",
  text: value,
});
const output = (...parts: ReadonlyArray<CodePart>): CodePart => ({
  _: "output",
  parts,
});

/** "Tools for the way you work": each card, and what using it looks like. */
export const tools = {
  heading: "Tools for the way you work",
  lede: "Test locally, keep routing in your repo, script the rest.",
  cards: [
    {
      icon: "Terminal",
      title: "CLI",
      body: "Deliver to localhost, and send test events.",
      more: { label: "Install the CLI", link: "cli" },
      // What a person runs: their local environment by its slug, a machine
      // listening for its `via: "listen"` destinations, and a test event.
      code: [
        punctuation("$"),
        " dh use k3x9m2pq7wzt\n",
        punctuation("$"),
        " dh listen\n",
        punctuation("$"),
        " dh trigger stripe invoice.paid",
      ],
    },
    {
      icon: "FileCode",
      title: "Config as code",
      body: "Routing in one TypeScript file, applied from CI.",
      more: { label: "See the config", link: "config" },
      // Broken after each source, so the longest line fits the card.
      code: [
        "connections: [\n  { source: ",
        str('"stripe"'),
        ",\n    destination: ",
        str('"api"'),
        " },\n  { source: ",
        str('"github"'),
        ",\n    destination: ",
        str('"deploy"'),
        " },\n]",
      ],
    },
    {
      icon: "Braces",
      title: "API",
      body: "An environment's webhooks, routing, issues and secrets, with an API key.",
      more: { label: "Use an API key", link: "apiKeys" },
      // A search of the environment's requests, broken so it fits the card.
      code: [
        punctuation("GET"),
        " /v1/environments/\n  env_01JD…/requests\n  ?q=",
        str("data.object.customer:cus_8x2f"),
      ],
    },
  ] satisfies ReadonlyArray<ToolCard>,
} as const;

/** One reason Durablehooks is safe to depend on, under its brand's logo. */
export interface Reason {
  readonly brand: BrandKey;
  readonly title: string;
  readonly body: string;
  readonly items: ReadonlyArray<string>;
}

/** "Ready for real traffic": what it is built on, and that it is open source. */
export const production = {
  heading: "Ready for real traffic",
  lede: "Built on Cloudflare Workers and Durable Objects.",
  reasons: [
    {
      brand: "cloudflare",
      title: "Dependable at the edge",
      body: "Every webhook is written to durable storage before it is acknowledged.",
      items: [
        "Accepts webhooks while your app is down",
        "Isolated storage for every environment",
        "At-least-once delivery",
      ],
    },
    {
      brand: "github",
      title: "Open source",
      body: "Apache-2.0. Use our cloud, or deploy to your own Cloudflare account.",
      items: [
        "Every line on GitHub",
        "The same dashboard, API and CLI",
        "No lock-in",
      ],
    },
  ] satisfies ReadonlyArray<Reason>,
} as const;

/** The last band of the home page: one more invitation to start. */
export const closing = {
  heading: "Get your first webhook through in minutes",
  note: startFreeNote,
  start: startFree,
  pricing: { label: "View pricing", link: "pricing" } satisfies Action,
} as const;

// ---- Not found ----

/** The page for any address the site does not have. */
export const notFound = {
  title: "Page not found · Durablehooks",
  kicker: "404",
  heading: "Page not found",
  description: "There is no page at this address.",
  home: { label: "Back to home", link: "home" } satisfies Action,
} as const;

/** "Works with every provider". */
export const providers: ReadonlyArray<BrandKey> = [
  "stripe",
  "github",
  "shopify",
  "clerk",
  "twilio",
  "linear",
  "resend",
  "slack",
  "discord",
  "vercel",
  "supabase",
  "hubspot",
  "gitlab",
  "zoom",
  "paypal",
  "twitch",
];

/**
 * Where a failure alert is sent, in the "Get alerted on failures" tile:
 * the workspace's members by mail, and a Slack incoming webhook.
 */
export const alertChannels: ReadonlyArray<Mark> = [
  { brand: "slack" },
  { icon: "Mail", label: "Email" },
];

// ---- Feature tiles ----

export type DotState = "delivered" | "pending" | "failed" | "none";

/**
 * One piece of a line in a tile's small picture of the product: text that
 * matters (`bold`), text that is cut when it runs long (`clip`), a rounded
 * `tag`, a status `dot`, and so on. `components/Preview.ts` draws each.
 */
export type Part =
  | { readonly _: "bold"; readonly text: string }
  | { readonly _: "text"; readonly text: string }
  | { readonly _: "clip"; readonly text: string; readonly mono: boolean }
  | { readonly _: "faint"; readonly text: string; readonly mono: boolean }
  | { readonly _: "tag"; readonly text: string; readonly mono: boolean }
  | { readonly _: "dot"; readonly state: DotState }
  | { readonly _: "arrow" }
  | { readonly _: "spacer" }
  | {
      readonly _: "button";
      readonly text: string;
      readonly primary: boolean;
      readonly icon?: IconName;
    }
  | { readonly _: "label"; readonly text: string }
  | { readonly _: "bar"; readonly step: 1 | 2 | 3 }
  | { readonly _: "marks"; readonly marks: ReadonlyArray<Mark> };

export interface Line {
  readonly parts: ReadonlyArray<Part>;
}

/** A tile's picture: still lines, or the live feed of arriving requests. */
export type Preview =
  | { readonly _: "lines"; readonly lines: ReadonlyArray<Line> }
  | { readonly _: "live" };

export type Direction = "in" | "out";

export interface Tile {
  readonly icon: IconName;
  readonly title: string;
  readonly body: string;
  readonly preview: Preview;
}

/** A band of the home page: a kicker, a heading, a line, and its tiles. */
export interface FeatureBand {
  /** The section's id, for links such as `/#receive`. */
  readonly id: string;
  readonly direction: Direction;
  readonly kicker: { readonly icon: IconName; readonly text: string };
  readonly heading: string;
  readonly lede: string;
  readonly tiles: ReadonlyArray<Tile>;
}

const bold = (text: string): Part => ({ _: "bold", text });
const text = (value: string): Part => ({ _: "text", text: value });
const clip = (value: string, mono = true): Part => ({
  _: "clip",
  text: value,
  mono,
});
const faint = (value: string, mono = false): Part => ({
  _: "faint",
  text: value,
  mono,
});
const dot = (state: DotState): Part => ({ _: "dot", state });
const arrow: Part = { _: "arrow" };
const spacer: Part = { _: "spacer" };
const line = (...parts: ReadonlyArray<Part>): Line => ({ parts });
const lines = (...all: ReadonlyArray<Line>): Preview => ({
  _: "lines",
  lines: all,
});

export const receive: FeatureBand = {
  id: "receive",
  direction: "in",
  kicker: { icon: "ArrowDownLeft", text: "Receive" },
  heading: "Receive webhooks from any provider",
  lede: "Give each provider a Durablehooks URL. Every webhook is stored, then delivered to your app.",
  tiles: [
    {
      icon: "Split",
      title: "Route and fan out",
      body: "Send each source to one destination or to many.",
      preview: lines(
        line(bold("stripe"), arrow, clip("api.acme.dev")),
        line(bold("stripe"), arrow, clip("audit.acme.dev")),
        line(bold("github"), arrow, clip("deploy.acme.dev")),
      ),
    },
    {
      icon: "ShieldCheck",
      title: "Verify signatures",
      body: "Built in for Stripe, GitHub, GitLab, Shopify, Svix and Standard Webhooks.",
      preview: lines(
        line(clip("stripe-signature")),
        line(clip("t=1795813200,v1=5257a869e7ec…")),
        line(
          dot("delivered"),
          bold("Verified"),
          spacer,
          faint("a forged one gets a 401"),
        ),
      ),
    },
    {
      icon: "Search",
      title: "Search every payload",
      body: "Find a webhook by any value in its body or headers.",
      preview: lines(
        line(clip("data.object.customer:cus_8x2f")),
        line(
          dot("delivered"),
          bold("invoice.paid"),
          spacer,
          faint("09:14", true),
        ),
        line(
          dot("delivered"),
          bold("customer.updated"),
          spacer,
          faint("09:02", true),
        ),
      ),
    },
  ],
};

export const deliver: FeatureBand = {
  id: "deliver",
  direction: "out",
  kicker: { icon: "ArrowUpRight", text: "Deliver" },
  heading: "Reliability you don't have to build",
  lede: "Every delivery to your app is signed, retried and traced.",
  tiles: [
    {
      icon: "Refresh",
      title: "Retry failures automatically",
      // The schedule's waits run from 30 seconds to 8 hours, nine in a day
      // (`RetrySchedule.ts`); a destination may set its own count, 0 to 20.
      body: "Nine retries over a day, or as many as a destination sets. Retry-After is respected.",
      preview: lines(
        line(
          dot("failed"),
          text("Attempt 1"),
          clip("503"),
          spacer,
          faint("09:14:02", true),
        ),
        line(
          dot("failed"),
          text("Attempt 2"),
          clip("timeout"),
          spacer,
          faint("+30 s", true),
        ),
        line(
          dot("delivered"),
          text("Attempt 3"),
          clip("200 OK"),
          spacer,
          faint("+2 min", true),
        ),
      ),
    },
    {
      icon: "History",
      title: "Replay any webhook",
      body: "One at a time or in bulk, from the dashboard or the API.",
      preview: lines(
        line(
          dot("failed"),
          bold("37 failed"),
          clip("in the last hour", false),
          spacer,
          {
            _: "button",
            text: "Replay all",
            primary: true,
            icon: "Replay",
          },
        ),
        line(clip("dlv_01M8E3F2"), bold("api"), spacer, faint("503", true)),
        line(clip("dlv_01M8E3D9"), bold("api"), spacer, faint("503", true)),
      ),
    },
    {
      icon: "ScanSearch",
      title: "Inspect every request",
      body: "Payload, headers, response and timing, live.",
      preview: { _: "live" },
    },
    {
      icon: "Signature",
      title: "Signed deliveries",
      body: "A secret per destination, so your app knows it came from us.",
      preview: lines(
        line(clip("webhook-signature")),
        line(clip("v1,K5oZfzN95Z9UVu1EsfQmfVNQ…")),
        line(
          dot("delivered"),
          bold("Signed"),
          spacer,
          faint("secret rolls without downtime"),
        ),
      ),
    },
    {
      icon: "BellRing",
      title: "Get alerted on failures",
      body: "Failures grouped into issues, sent by email and to Slack.",
      preview: lines(
        line(
          dot("failed"),
          bold("api is failing: 503"),
          spacer,
          faint("2 min ago", true),
        ),
        line(clip("37 deliveries · 52 failed attempts", false)),
        line(faint("Sent to"), { _: "marks", marks: alertChannels }),
      ),
    },
    {
      icon: "ChartGantt",
      title: "Trace every delivery",
      body: "Follow one webhook from arrival to response.",
      preview: lines(
        line(
          { _: "label", text: "Received" },
          { _: "bar", step: 1 },
          spacer,
          faint("4 ms", true),
        ),
        line(
          { _: "label", text: "Queued" },
          { _: "bar", step: 2 },
          spacer,
          faint("11 ms", true),
        ),
        line(
          { _: "label", text: "Delivered" },
          { _: "bar", step: 3 },
          spacer,
          faint("142 ms", true),
        ),
      ),
    },
  ],
};

/**
 * The invented requests the "Inspect every request" tile shows arriving,
 * one every `beatSeconds`, round and round. `to` is how many destinations
 * each goes to. The tile shows `initialAges.length` of them at a time.
 */
export interface FeedItem {
  readonly source: string;
  readonly event: string;
  readonly to: number;
}

export const feed: ReadonlyArray<FeedItem> = [
  { source: "stripe", event: "invoice.paid", to: 2 },
  { source: "github", event: "push", to: 1 },
  { source: "stripe", event: "payment_intent.succeeded", to: 2 },
  { source: "clerk", event: "user.created", to: 1 },
  { source: "shopify", event: "orders/create", to: 1 },
  { source: "stripe", event: "customer.subscription.updated", to: 2 },
  { source: "linear", event: "Issue", to: 1 },
];

export const beatSeconds = 2.4;

/** How old each row the tile shows is, in seconds, from the newest down. */
export const initialAges: ReadonlyArray<number> = [0, 2, 5, 7];

// ---- Pricing ----

export interface Plan {
  readonly name: string;
  /** A tag beside the name, such as "Most popular". */
  readonly tag?: string;
  /** The emphasised plan has a dark border and the primary button. */
  readonly featured: boolean;
  readonly price: string;
  /** After the price, smaller: " / month". */
  readonly per?: string;
  readonly blurb: string;
  readonly features: ReadonlyArray<string>;
  readonly action: { readonly label: string; readonly link: LinkName };
}

export const pricing = {
  heading: "Start free, scale as you grow",
  lede: "Every plan includes retries, replay and the CLI.",
} as const;

/** The pricing page's title and description, for a browser and a search engine. */
export const pricingHead = {
  title: "Pricing · Durablehooks",
  description: `${pricing.heading}. ${pricing.lede}`,
} as const;

/** Placeholders, every one of them: no price or limit here is decided. */
export const plans: ReadonlyArray<Plan> = [
  {
    name: "Free",
    featured: false,
    price: "$0",
    blurb: "For side projects and trying it out.",
    features: [
      "10,000 webhooks a month",
      "3 days of history",
      "Retries and replay",
      "Local forwarding",
    ],
    action: startFree,
  },
  {
    name: "Team",
    tag: "Most popular",
    featured: true,
    price: "$49",
    per: " / month",
    blurb: "For products that depend on their webhooks.",
    features: [
      "1 million webhooks a month",
      "30 days of history",
      "Unlimited environments",
      "Invite your whole team",
    ],
    action: { label: "Get started", link: "signUp" },
  },
  {
    name: "Self-hosted",
    featured: false,
    price: "Free",
    blurb: "Open source, on your own Cloudflare account.",
    features: [
      "No limits but your own",
      "Your data stays with you",
      "Apache-2.0 licensed",
      "Same dashboard, API and CLI",
    ],
    action: { label: "View on GitHub", link: "github" },
  },
];
