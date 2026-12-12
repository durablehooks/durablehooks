/**
 * The parts of the site that will change, as typed data in one place: the
 * header's links, the providers and channels shown by their logos, the
 * feature tiles, and the pricing plans. The pages under `pages/` lay this
 * out; edit it here, not in their markup.
 *
 * The copy began as the owner's, from `docs/mockups/marketing.html`. It
 * claims only what the product does today, checked against the code:
 * search engines and answer engines repeat a page's claims as fact, so a
 * feature is added here when it ships, never before.
 *
 * Nothing here is markup. A link is named by its key in `Links.ts`, which
 * holds the addresses; an icon by its name in `components/Icon.ts`, which
 * holds the drawings; a brand by its key, whose logo is in `Logos.ts` and
 * whose colour is a token.
 */
import * as Billing from "@durablehooks/billing/domain/Plan";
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
  signUp: { label: "Get started", link: "localDocs" },
} as const satisfies Record<string, Action>;

/** The footer's line, after the mark. */
export const footerTagline = "Webhook testing and delivery.";

/** The footer's links, after its tagline. */
export const footerLinks: ReadonlyArray<NavItem> = [
  { label: "Pricing", link: "pricing" },
  { label: "Docs", link: "docs" },
  { label: "GitHub", link: "github" },
  { label: "Licences", link: "licence" },
];

// ---- Home page ----

/** What Durablehooks is, in one line: under the headline, and the page's description. */
export const tagline =
  "Test signed webhooks on localhost with your coding agent or CLI. Receive, verify, retry and replay production deliveries with Durablehooks.";

/** The home page's title and description, for a browser and a search engine. */
export const homeHead = {
  title: "Durablehooks · Test webhooks locally and deliver them reliably",
  description: tagline,
} as const;

/** The invitation to start, on the hero, the closing band and the Free plan. */
export const startFree: Action = {
  label: "Connect your app",
  link: "quickstart",
};

/** What starting costs, under each invitation to start. */
export const startFreeNote =
  "Managed accounts are by invitation. Local testing is open to everyone.";

/** The diagram shows both sides of the same delivery. */
export const hero = {
  headline: "Webhooks you can ",
  accent: "replay.",
  lede: "Test a signed webhook on localhost. Fix your handler. Replay the event.",
  scope: "In production, we store each webhook and retry failed deliveries.",
  start: { label: "Try it locally", link: "localDocs" },
  setup: { label: "Set up with an agent", link: "agent" },
  note: "No account needed locally · Managed access by invitation",
  shortcuts: [
    { icon: "ChartGantt", label: "Trace deliveries", link: "inspect" },
    { icon: "Replay", label: "Replay failures", link: "deliver" },
    { icon: "Terminal", label: "Test locally", link: "local" },
  ],
  proof: [
    {
      icon: "Globe",
      title: "Stored before we acknowledge",
      body: "Your provider gets a response even when your app is down.",
      link: "receiving",
    },
    {
      icon: "ShieldCheck",
      title: "Signature checks",
      body: "Block forged events before they reach your app.",
      link: "verification",
    },
    {
      icon: "Refresh",
      title: "Automatic retries",
      body: "Recover from downtime, then replay any misses.",
      link: "retries",
    },
  ],
} as const;

export const setupMethods = [
  {
    title: "Coding agent",
    steps: [
      "Give your agent the local setup prompt and the event you want to handle.",
      "Ask it to test a valid signature, a tampered body and a duplicate. Check the result in your app.",
      "For a hosted route, choose Copy agent prompt in Get started and review the destination before going live.",
    ],
    link: "agent",
    action: "Get the local setup prompt",
  },
  {
    title: "Terminal",
    steps: [
      "Point dh dev at your local handler and choose a sample with dh events.",
      "Trigger the event, check the response and replay it after each change.",
      "When you need real events, connect a hosted source and run dh listen.",
    ],
    link: "localDocs",
    action: "Test your handler",
  },
  {
    title: "Dashboard",
    steps: [
      "In Get started, choose Test event, then Send test event.",
      "Enter your public URL and choose Connect.",
      "Open the timeline to see your app’s response. Choose Copy for agent to share the delivery status without the payload.",
    ],
    link: "quickstart",
    action: "Follow the dashboard steps",
  },
] as const;

export const providersHeading = "Bring your own webhook source";
export const providersNote =
  "Connect Polar or GitHub with browser approval. For other services, register your Durablehooks URL with the provider and configure its signature check.";

/** An abbreviated transcript of two attempts at the same local delivery. */
export const tools = {
  heading: "Reproduce the failure on localhost.",
  lede: "Trigger a signed Stripe invoice without making a payment. Use a built-in example or your own JSON. Your agent can inspect the response and rerun the same event after a fix.",
  more: { label: "Try the local walkthrough", link: "localDocs" },
  resources: [
    { label: "Agent setup", link: "agent" },
    { label: "CLI reference", link: "cli" },
    { label: "Routing as code", link: "config" },
  ],
  command: "$ dh dev stripe --to localhost:3000/billing",
  event: "$ dh trigger stripe invoice.paid --dev",
  first: "Attempt 1   503   12ms",
  replay: "$ dh replay latest",
  response: "Attempt 2   200   84ms",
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
  heading: "Keep receiving while your app is down.",
  lede: "Point the provider at Durablehooks and keep the same HTTP handler in production.",
  reasons: [
    {
      brand: "cloudflare",
      title: "Managed delivery",
      body: "Cloudflare Durable Objects store each request before we acknowledge it.",
      items: [
        "Accepts webhooks while your app is down",
        "Isolated storage for every environment",
        "At-least-once delivery",
      ],
    },
    {
      brand: "github",
      title: "Open-source core",
      body: "Self-host the Apache-2.0 core on Cloudflare. Cloud features use the Elastic License 2.0.",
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
  heading: "Ready for real webhooks?",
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

/** Examples of services that can post to an HTTP source. */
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
  heading: "Verify before you deliver.",
  lede: "Turn on signature checks for Stripe, GitHub or Shopify. Hold invalid requests for review before they can change an order.",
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
      icon: "Search",
      title: "Search every payload",
      body: "Find a webhook by a value in its body or headers.",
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
    {
      icon: "ScanSearch",
      title: "Inspect every request",
      body: "Payload, headers, response and timing, live.",
      preview: { _: "live" },
    },
  ],
};

export const deliver: FeatureBand = {
  id: "deliver",
  direction: "out",
  kicker: { icon: "ArrowUpRight", text: "Deliver" },
  heading: "Replay only what failed.",
  lede: "Billing went down, but the audit log got the event. After the fix, replay billing without writing to the log twice.",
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
  readonly featured: boolean;
  readonly price: string;
  readonly blurb: string;
  readonly features: ReadonlyArray<string>;
}

export const pricing = {
  heading: "Start free, scale as you grow",
  lede: "Local testing is free without an account. Managed access is by invitation and includes storage, retries and replay. Environments share the workspace allowance. Prices are in USD before tax.",
  preview: "Plan preview. Paid checkout is unavailable on this deployment.",
  live: "Workspace owners can choose a plan in Settings → Usage.",
} as const;

export const pricingHead = {
  title: "Pricing · Durablehooks",
  description:
    "Compare Free, Pro and Scale by monthly price, included deliveries, overage rates and webhook history.",
} as const;

const count = (n: number) => n.toLocaleString("en-US");
const dollars = (cents: number) => "$" + cents / 100;
const card = (plan: Billing.Plan, name: string, blurb: string): Plan => ({
  name,
  featured: plan.name === "pro",
  price: dollars(plan.monthlyCents),
  blurb,
  features: [
    count(plan.allowance) + " billable deliveries",
    plan.overageCentsPer100k === null
      ? "Webhooks refused at " +
        count(
          Math.ceil((plan.allowance * (plan.refusedAtPercent ?? 100)) / 100),
        ) +
        " deliveries"
      : dollars(plan.overageCentsPer100k) + " per 100,000 extra deliveries",
    "Up to " + plan.historyDays + " days of history",
    plan.environments === null
      ? "Unlimited environments"
      : plan.environments + " environments",
    plan.members === null ? "Unlimited members" : plan.members + " members",
    "Up to " + plan.maxRetries + " retries per destination",
  ],
});
export const plans: ReadonlyArray<Plan> = [
  card(Billing.free, "Free", "For trying out a webhook integration."),
  card(Billing.pro, "Pro", "For teams running webhooks in production."),
  card(Billing.scale, "Scale", "For high volume and longer history."),
];
