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
  { label: "Product", link: "product" },
  { label: "CLI", link: "cli" },
  { label: "Pricing", link: "pricing" },
  { label: "Docs", link: "docs", optional: true },
  { label: "GitHub", link: "github", optional: true },
];

/** A link drawn as a button or a link: what it says, and where it leads. */
export interface Action {
  readonly label: string;
  readonly link: LinkName;
}

/**
 * The header's two ways in, after its links: Sign in, and a button. On a
 * deployment whose sign-up is open to anyone, the button makes an account
 * (`signUp`). Closed, most visitors could not make one, so it offers
 * both integration paths (`start`), and no page of the site claims sign-up is open.
 */
export const headerActions = {
  signIn: { label: "Sign in", link: "signIn" },
  start: { label: "Get started", link: "start" },
  signUp: { label: "Sign up", link: "signUp" },
} as const satisfies Record<string, Action>;

/** The footer's line, after the mark. */
export const footerTagline = "Webhook infrastructure you can count on.";

/** The footer's links, after its tagline. */
export const footerLinks: ReadonlyArray<NavItem> = [
  { label: "Pricing", link: "pricing" },
  { label: "Docs", link: "docs" },
  { label: "GitHub", link: "github" },
  { label: "Guides", link: "guides" },
  { label: "Compare", link: "compare" },
  { label: "Blog", link: "blog" },
  { label: "Tools", link: "tools" },
  { label: "Licences", link: "licence" },
];

// ---- Home page ----

/** The site's introduction, also used by answer engines. */
export const tagline =
  "Receive webhooks from any provider, send signed events to customers and replay failed deliveries. Test locally with the open-source CLI.";

export const homeHead = {
  title: "Durablehooks · Webhook infrastructure you can count on",
  description: tagline,
} as const;

export const hero = {
  headline: "Webhook infrastructure ",
  accent: "you can count on.",
  lede: "Receive webhooks from any provider and send signed events to your customers. Track every attempt and replay failed deliveries.",
  illustration:
    "Webhook traffic flows from multiple senders through Durablehooks to different destinations.",
  start: headerActions.start,
  docs: { label: "Read the docs", link: "docs" },
  local: {
    label: "Test your app without an account",
    link: "localHandler",
  },
} as const;

export const toolsHead = {
  title:
    "Webhook tester, payload generator and signature verifier · Durablehooks",
  description:
    "Create a test URL, generate sample webhook payloads and check GitHub or Shopify signatures in your browser.",
} as const;

export const startHead = {
  title: "Get started · Durablehooks",
  description:
    "Connect a webhook provider or publish signed events from your app. Start locally or use the managed service.",
} as const;

export const testUrlLabel = "Get a test URL";

export const gettingStarted = {
  title: "What do you want to do?",
  description:
    "Start with a test webhook or set up your app with a coding agent.",
  prompt: "Copy prompt for agent",
  fallback: "View prompt for agent",
  paths: [
    {
      icon: "ArrowDownLeft",
      title: "Receive webhooks",
      body: "See what Stripe, GitHub or another service sends you. Try it for an hour without an account.",
      primary: { label: testUrlLabel, link: "inbox" },
      agent: "agent",
      links: [
        { icon: "Globe", label: "Connect a service", link: "quickstart" },
        {
          icon: "Terminal",
          label: "Test your app locally",
          link: "localHandler",
        },
      ],
    },
    {
      icon: "ArrowUpRight",
      title: "Send webhooks",
      body: "Let customers know when an order ships or an invoice is paid in your app.",
      primary: { label: "See how to send", link: "subscriber" },
      agent: "sendAgent",
      links: [
        { icon: "FileCode", label: "Send from your app", link: "publishApi" },
        {
          icon: "Terminal",
          label: "Send from the terminal",
          link: "publishCli",
        },
      ],
    },
  ],
} as const;

export const providersHeading = "Which providers can I use?";
export const providersNote =
  "Any service that posts to a URL. Connect Polar or GitHub directly, or paste your URL into your provider’s webhook settings.";

/** An abbreviated transcript of two attempts at the same local delivery. */
export const tools = {
  choice: {
    icon: "Terminal",
    label: "Develop locally",
    short: "Local",
    benefit: "Test webhooks on your machine.",
  },
  heading: "Bring real traffic to localhost.",
  lede: "Try signed webhooks in your local app. Use dh listen when you’re ready to receive events from a real service.",
  tunnel: "Connect localhost",
  example: "Local simulation · open-source CLI",
  demo: "npx durablehooks@latest demo",
  note: "Free local testing. No account required.",
  agent: "Set up with an agent",
  more: { label: "Try it locally", link: "localDocs" },
  resources: [
    { label: "Inspect requests", link: "inspect" },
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
  heading: "Managed or self-hosted",
  lede: "Use the same handler with Durablehooks Cloud or your own deployment.",
  reasons: [
    {
      brand: "cloudflare",
      title: "Managed delivery",
      body: "Keep receiving webhooks during outages and deployments. Recover failed deliveries from the dashboard or CLI.",
      items: [
        "Automatic retries and manual replay",
        "Separate storage for each environment",
        "At-least-once delivery",
      ],
    },
    {
      brand: "github",
      title: "Open-source core",
      body: "Run the Apache 2.0 core on Cloudflare. Hosted features use the Elastic License 2.0.",
      items: [
        "Source code on GitHub",
        "Dashboard, API and CLI",
        "Routing in a TypeScript config file",
      ],
    },
  ] satisfies ReadonlyArray<Reason>,
} as const;

/** The next step after local testing is connecting a hosted app. */
export const closing = {
  heading: "Connect your first webhook",
  note: "The free plan includes 10,000 deliveries per month.",
  start: "Connect your app",
  pricing: { label: "View pricing", link: "pricing" } satisfies Action,
} as const;

/** A missing page offers a route back home. */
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
 * Where a failure alert is sent, in the "Failure alerts" tile:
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

export interface Tile {
  readonly label: string;
  readonly icon: IconName;
  readonly title: string;
  readonly body: string;
  readonly preview: Preview;
}

export interface WorkflowChoice {
  readonly icon: IconName;
  readonly label: string;
  readonly short: string;
  readonly benefit: string;
}

export interface FeatureBand {
  readonly choice: WorkflowChoice;
  readonly id: "receive" | "send" | "forward" | "monitor" | "deliver";
  readonly heading: string;
  readonly lede: string;
  readonly action: Action;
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

export const workflows: ReadonlyArray<FeatureBand> = [
  {
    id: "receive",
    choice: {
      icon: "ArrowDownLeft",
      label: "Receive webhooks",
      short: "Receive",
      benefit: "Inspect requests and verify signatures.",
    },
    heading: "One URL for any sender.",
    lede: "See what a service sends before you write any code. Check signatures to block forged requests.",
    action: { label: "Explore signature checks", link: "verification" },
    tiles: [],
  },
  {
    id: "send",
    choice: {
      icon: "ArrowUpRight",
      label: "Send webhooks",
      short: "Send",
      benefit: "Deliver signed events to customers.",
    },
    heading: "Send webhooks to customers.",
    lede: "Publish an event once. Each matching endpoint gets a signed request, automatic retries and its own delivery history.",
    action: { label: "Set up publishing", link: "sending" },
    tiles: [],
  },
  {
    id: "forward",
    choice: {
      icon: "Split",
      label: "Forward",
      short: "Forward",
      benefit: "Route one event to multiple services.",
    },
    heading: "One event, many destinations.",
    lede: "Forward the same event to billing and analytics. Each destination gets its own signing secret. Cloud destinations retry automatically by default.",
    action: { label: "Set up forwarding", link: "quickstart" },
    tiles: [
      {
        icon: "Split",
        label: "Routing",
        title: "Route by source",
        body: "Connect one webhook URL to multiple destinations. Each delivery has its own retry history.",
        preview: lines(
          line(bold("stripe"), arrow, clip("/billing")),
          line(bold("stripe"), arrow, clip("/analytics")),
          line(bold("github"), arrow, clip("/deploy")),
        ),
      },
      {
        icon: "Signature",
        label: "Signing",
        title: "Signed deliveries",
        body: "Verify deliveries in your app with a separate signing secret for each destination.",
        preview: lines(
          line(clip("webhook-signature")),
          line(clip("v1,K5oZfzN95Z9UVu1EsfQmfVNQ…")),
          line(dot("delivered"), bold("Signed"), spacer, faint("Key rotation")),
        ),
      },
      {
        icon: "Refresh",
        label: "Retries",
        title: "Automatic retries",
        // The schedule's waits run from 30 seconds to 8 hours, nine in a day
        // (`RetrySchedule.ts`); a destination may set its own count, 0 to 20.
        body: "Set a retry limit for each cloud destination. Deliveries through dh listen get one attempt.",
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
    ],
  },
  {
    id: "monitor",
    choice: {
      icon: "ChartGantt",
      label: "Monitor",
      short: "Monitor",
      benefit: "Trace requests and spot failures.",
    },
    heading: "Follow every attempt.",
    lede: "Find a webhook by order ID, inspect the payload and see how each destination responded.",
    action: { label: "Explore activity", link: "inspect" },
    tiles: [
      {
        icon: "ScanSearch",
        label: "Activity",
        title: "Inspect every request",
        body: "View the payload, headers and delivery attempts for each webhook.",
        preview: { _: "live" },
      },
      {
        icon: "Search",
        label: "Search",
        title: "Find a webhook",
        body: "Search request bodies and headers for an order or customer ID.",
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
        icon: "BellRing",
        label: "Alerts",
        title: "Failure alerts",
        body: "Group related failures into one issue. Get alerts in Slack or by email.",
        preview: lines(
          line(
            dot("failed"),
            bold("billing · HTTP 503"),
            spacer,
            faint("2 min ago", true),
          ),
          line(clip("37 deliveries · 52 failed attempts", false)),
          line(faint("Sent to"), { _: "marks", marks: alertChannels }),
        ),
      },
    ],
  },
  {
    id: "deliver",
    choice: {
      icon: "Replay",
      label: "Replay",
      short: "Replay",
      benefit: "Retry only the endpoint that failed.",
    },
    heading: "Replay a failed delivery",
    lede: "Retry one endpoint without resending to the others.",
    action: { label: "Learn about replay", link: "replay" },
    tiles: [],
  },
];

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
  heading: "Webhook delivery pricing",
  lede: "Local testing is free. Choose a managed plan based on delivery volume and how long you need to keep your webhook history.",
  preview: "Plan preview. Paid checkout is unavailable.",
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
  card(Billing.free, "Free", "For your first integration."),
  card(Billing.pro, "Pro", "For production apps."),
  card(Billing.scale, "Scale", "For higher volume and longer history."),
];
