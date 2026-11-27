/**
 * The parts of the site that will change, as typed data in one place: the
 * header's links, the providers and channels shown by their logos, the
 * feature tiles, and the pricing plans. The pages in `HomePage.ts` and
 * `PricingPage.ts` lay this out; edit it here, not in their markup.
 *
 * The copy is the owner's, from `docs/mockups/marketing.html`, word for
 * word. Every price and limit in `plans` is a placeholder: none is decided.
 *
 * Links are named by their key in `Links.ts`, which holds the addresses.
 */
import type { LinkName } from "./Links.ts";

/** A symbol in `Sprite.ts`: `u-*` and `i-*` are icons, `l-*` are logos. */
export type IconId = `${"u" | "i" | "l"}-${string}`;

/** A brand whose logo is in the sprite as `l-<key>`. */
export interface Brand {
  readonly name: string;
  /** The brand's own colour. Without one the logo takes the text colour. */
  readonly colour?: string;
}

const brandList = {
  stripe: { name: "Stripe", colour: "#635BFF" },
  github: { name: "GitHub" },
  shopify: { name: "Shopify", colour: "#7AB55C" },
  clerk: { name: "Clerk", colour: "#6C47FF" },
  twilio: { name: "Twilio", colour: "#F22F46" },
  linear: { name: "Linear", colour: "#5E6AD2" },
  resend: { name: "Resend" },
  slack: { name: "Slack", colour: "#E01E5A" },
  discord: { name: "Discord", colour: "#5865F2" },
  vercel: { name: "Vercel" },
  supabase: { name: "Supabase", colour: "#3FCF8E" },
  hubspot: { name: "HubSpot", colour: "#FF7A59" },
  gitlab: { name: "GitLab", colour: "#FC6D26" },
  zoom: { name: "Zoom", colour: "#0B5CFF" },
  paypal: { name: "PayPal", colour: "#0070E0" },
  twitch: { name: "Twitch", colour: "#9146FF" },
  cloudflare: { name: "Cloudflare", colour: "#F38020" },
  amazonsqs: { name: "AWS SQS", colour: "#FF4F8B" },
  amazons3: { name: "Amazon S3", colour: "#569A31" },
  googlepubsub: { name: "Google Pub/Sub", colour: "#4285F4" },
  apachekafka: { name: "Kafka" },
  rabbitmq: { name: "RabbitMQ", colour: "#FF6600" },
  snowflake: { name: "Snowflake", colour: "#29B5E8" },
  datadog: { name: "Datadog", colour: "#8A5FD0" },
  microsoftteams: { name: "Microsoft Teams", colour: "#6264A7" },
  pagerduty: { name: "PagerDuty", colour: "#06AC38" },
  opsgenie: { name: "Opsgenie", colour: "#2684FF" },
} as const satisfies Record<string, Brand>;

export type BrandKey = keyof typeof brandList;

export const brands: Readonly<Record<BrandKey, Brand>> = brandList;

/**
 * Something shown by its mark: a brand's logo, or an icon with a label and
 * an optional colour class (`out` is the outbound accent).
 */
export type Mark =
  | { readonly brand: BrandKey; readonly label?: string }
  | {
      readonly icon: IconId;
      readonly label: string;
      readonly colour?: "out";
    };

/** The site header's links, in order. `optional` ones hide on narrow screens. */
export interface NavItem {
  readonly label: string;
  readonly link: LinkName;
  readonly optional?: boolean;
}

export const nav: ReadonlyArray<NavItem> = [
  { label: "Receive", link: "receive" },
  { label: "Send", link: "send" },
  { label: "Pricing", link: "pricing" },
  { label: "Docs", link: "docs", optional: true },
  { label: "GitHub", link: "github", optional: true },
];

/** The footer's links, after its tagline. */
export const footerLinks: ReadonlyArray<NavItem> = [
  { label: "Pricing", link: "pricing" },
  { label: "Docs", link: "docs" },
  { label: "GitHub", link: "github" },
  { label: "Apache-2.0", link: "licence" },
];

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

/** "Deliver to", under the sending features. */
export const destinations: ReadonlyArray<Mark> = [
  { icon: "u-webhook", label: "Webhooks", colour: "out" },
  { brand: "cloudflare", label: "Cloudflare Queues" },
  { brand: "amazonsqs" },
  { brand: "amazons3" },
  { brand: "googlepubsub" },
  { brand: "apachekafka" },
  { brand: "rabbitmq" },
  { brand: "snowflake" },
  { brand: "datadog" },
];

/** Where a failure alert is sent, in the "Get alerted on failures" tile. */
export const alertChannels: ReadonlyArray<Mark> = [
  { brand: "slack" },
  { brand: "discord" },
  { brand: "microsoftteams" },
  { brand: "pagerduty" },
  { brand: "opsgenie" },
  { icon: "u-mail", label: "Email" },
];

// ---- Feature tiles ----

export type DotState = "delivered" | "pending" | "failed" | "none";

/**
 * One piece of a line in a tile's small picture of the product. Each is a
 * class of the mockup: `bold` is `<b>`, `clip` is the truncating `.clip`,
 * `tag` the rounded `.tag`, and so on.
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
      readonly icon?: IconId;
    }
  | { readonly _: "label"; readonly text: string }
  | { readonly _: "bar"; readonly step: 1 | 2 | 3 }
  | { readonly _: "marks"; readonly marks: ReadonlyArray<Mark> };

export interface Line {
  readonly parts: ReadonlyArray<Part>;
  /** Greyed and struck through: an event a filter skipped. */
  readonly off?: boolean;
}

/** A tile's picture: still lines, or the live feed of arriving requests. */
export type Preview =
  | { readonly _: "lines"; readonly lines: ReadonlyArray<Line> }
  | { readonly _: "live" };

export type Direction = "in" | "out" | "both";

export interface Tile {
  readonly icon: IconId;
  readonly title: string;
  readonly body: string;
  readonly preview: Preview;
}

/** A band of the home page: a kicker, a heading, a line, and its tiles. */
export interface FeatureBand {
  /** The section's id, for links such as `/#receive`. */
  readonly id?: string;
  readonly direction: Direction;
  readonly kicker: { readonly icon: IconId; readonly text: string };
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
const tag = (value: string, mono = true): Part => ({
  _: "tag",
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
  kicker: { icon: "u-arrow-down-left", text: "Receive" },
  heading: "Receive webhooks from any provider",
  lede: "Give each provider a Durablehooks URL. Every webhook is stored, then delivered to your endpoints.",
  tiles: [
    {
      icon: "u-split",
      title: "Route and fan out",
      body: "Send each source to one destination or to many.",
      preview: lines(
        line(bold("stripe"), arrow, clip("api.acme.dev")),
        line(bold("stripe"), arrow, clip("audit.acme.dev")),
        line(bold("github"), arrow, clip("deploy.acme.dev")),
      ),
    },
    {
      icon: "u-filter",
      title: "Filter what gets delivered",
      body: "Drop the events a destination doesn't need.",
      preview: lines(
        line(tag("type"), faint("matches"), tag("invoice.*")),
        line(dot("delivered"), clip("invoice.paid")),
        {
          off: true,
          parts: [
            dot("none"),
            clip("customer.updated"),
            spacer,
            text("skipped"),
          ],
        },
      ),
    },
    {
      icon: "u-shield-check",
      title: "Verify signatures",
      body: "Built in for Stripe, GitHub, Shopify and more.",
      preview: lines(
        line(clip("stripe-signature")),
        line(clip("t=1795813200,v1=5257a869e7ec…")),
        line(
          dot("delivered"),
          bold("Verified"),
          spacer,
          faint("forwarded byte for byte"),
        ),
      ),
    },
  ],
};

export const send: FeatureBand = {
  id: "send",
  direction: "out",
  kicker: { icon: "u-arrow-up-right", text: "Send" },
  heading: "Send webhooks to your customers",
  lede: "Post an event once. Durablehooks signs it and delivers it to every endpoint that subscribed.",
  tiles: [
    {
      icon: "u-signature",
      title: "Sign every payload",
      body: "A secret per endpoint, so customers can verify it's you.",
      preview: lines(
        line(clip("x-durablehooks-signature")),
        line(clip("t=1795813200,v1=9f2c41d07ab3…")),
        line(
          dot("delivered"),
          bold("Signed"),
          spacer,
          faint("secret rotates without downtime"),
        ),
      ),
    },
    {
      icon: "u-building-2",
      title: "Endpoints for every customer",
      body: "Each customer adds their own URLs, kept apart from the rest.",
      preview: lines(
        line(bold("acme"), clip("hooks.acme.dev"), spacer, dot("delivered")),
        line(
          bold("globex"),
          clip("api.globex.com/events"),
          spacer,
          dot("delivered"),
        ),
        line(
          bold("initech"),
          clip("initech.io/webhooks"),
          spacer,
          dot("failed"),
        ),
      ),
    },
    {
      icon: "u-tags",
      title: "Subscribe by event type",
      body: "Each endpoint gets only the events it asked for.",
      preview: lines(
        line(clip("hooks.acme.dev"), spacer, tag("invoice.*")),
        line(clip("api.globex.com/events"), spacer, tag("user.created")),
        line(clip("initech.io/webhooks"), spacer, tag("all events", false)),
      ),
    },
  ],
};

export const both: FeatureBand = {
  direction: "both",
  kicker: { icon: "u-arrow-left-right", text: "Both directions" },
  heading: "Reliability you don't have to build",
  lede: "Inbound or outbound, every delivery gets the same treatment.",
  tiles: [
    {
      icon: "u-refresh-cw",
      title: "Retry failures automatically",
      body: "Exponential backoff until your endpoint is back.",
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
      icon: "u-history",
      title: "Replay any webhook",
      body: "One at a time or in bulk, from the dashboard or the API.",
      preview: lines(
        line(
          dot("failed"),
          bold("37 failed"),
          clip("in the last hour", false),
          spacer,
          { _: "button", text: "Replay all", primary: true, icon: "i-replay" },
        ),
        line(clip("dlv_01M8E3F2"), bold("api"), spacer, faint("503", true)),
        line(clip("dlv_01M8E3D9"), bold("api"), spacer, faint("503", true)),
      ),
    },
    {
      icon: "u-scan-search",
      title: "Inspect every request",
      body: "Payload, headers, response and timing, live.",
      preview: { _: "live" },
    },
    {
      icon: "u-gauge",
      title: "Control delivery rate",
      body: "Queue spikes and throttle each destination.",
      preview: lines(
        line(bold("api"), clip("api.acme.dev"), spacer, tag("50 / sec")),
        line(dot("pending"), bold("1,204 queued"), spacer, faint("draining")),
        line(
          bold("audit"),
          clip("audit.acme.dev"),
          spacer,
          tag("no limit", false),
        ),
      ),
    },
    {
      icon: "u-bell-ring",
      title: "Get alerted on failures",
      body: "Know a destination is down before your customers do.",
      preview: lines(
        line(
          dot("failed"),
          bold("api is failing"),
          spacer,
          faint("2 min ago", true),
        ),
        line(clip("37 deliveries returned 503 since 09:14", false)),
        line(faint("Sent to"), { _: "marks", marks: alertChannels }),
      ),
    },
    {
      icon: "u-chart-gantt",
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
 * one every `beatSeconds`. `to` is how many destinations each goes to.
 * The page renders the first four; the script in `LiveFeed.ts` animates
 * the rest.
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

/** The ages, in seconds, of the rows shown before the first beat. */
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
    action: { label: "Start for free", link: "signUp" },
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
      "Deploys with one command",
      "Same dashboard, API and CLI",
    ],
    action: { label: "Read the deploy guide", link: "deployGuide" },
  },
];
