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
  { label: "Status", link: "status" },
  { label: "Security", link: "security" },
  { label: "Reliability", link: "reliability" },
  { label: "Support", link: "support" },
  { label: "Changelog", link: "changelog" },
  { label: "Privacy", link: "privacy" },
  { label: "Terms", link: "terms" },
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
  headline: "The reliable webhook platform ",
  accent: "for developers.",
  lede: "Receive and send webhooks without building the infrastructure. We handle verification, retries and replay.",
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
  title: "Free webhook tester · Durablehooks",
  description:
    "Get a temporary webhook URL, send a test event and inspect the request body and content type without creating an account.",
} as const;

export const toolPages = {
  tester: {
    ...toolsHead,
    path: "/tools",
    label: "Tester",
    heading: "Webhook tester",
    lede: "Send a test event to a temporary URL and inspect the request. Anyone with the URL can post. Use sample data only.",
  },
  generator: {
    path: "/tools/payload-generator",
    label: "Payload generator",
    heading: "Webhook payload generator",
    title: "Webhook payload generator · Durablehooks",
    description:
      "Generate example GitHub and Shopify requests with matching test signatures.",
    lede: "Start with a signed example. Choose a provider and generate a new body to try another event.",
  },
  verifier: {
    path: "/tools/signature-verifier",
    label: "Signature verifier",
    heading: "Webhook signature verifier",
    title: "Webhook signature verifier · Durablehooks",
    description:
      "Check a GitHub or Shopify signature against the exact request body in your browser.",
    lede: "Paste a test body, secret and signature. Check the original request, then change one byte and try again.",
  },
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

/** These notices describe the hosted service. Self-hosters operate their own data stores. */
export const policies = {
  status: {
    title: "Service status · Durablehooks",
    heading: "Service status",
    description:
      "Reload for fresh checks from our web server. A timeout or missing result means we could not verify that service.",
    sections: [
      ["Management API", "Sign-in options · Unknown"],
      ["Webhook ingress", "Ingest worker · Unknown"],
      [
        "Delivery to destinations",
        "Unknown · These checks do not send webhooks, measure queues or test your endpoint. Check Activity for individual attempts.",
      ],
    ],
  },
  security: {
    title: "Security and data handling · Durablehooks",
    heading: "Security and data handling",
    description:
      "Webhook URLs, headers, bodies and responses can contain personal data and credentials. Treat access to request history as access to that data.",
    sections: [
      [
        "Before you connect a provider",
        "Use a separate environment for testing. Verify signatures and check how your source handles failed verification before routing real traffic. Give each integration its own API key and revoke unused keys.",
      ],
      [
        "Who can see a request?",
        "Workspace members with access can inspect stored requests and responses. Routing can send data to configured destinations and local listeners. Use synthetic payloads in temporary inboxes.",
      ],
      [
        "What stays on file",
        "Hosted request history normally lasts up to 3 days on Free, 30 on Pro and 90 on Scale. Storage limits can shorten these windows. Pending deliveries can last longer. Usage totals and issue summaries can outlast requests. See our privacy notice for service providers and account data.",
      ],
    ],
  },
  reliability: {
    title: "Webhook reliability · Durablehooks",
    heading: "Webhook reliability",
    description:
      "A successful receipt tells the sender we stored the request. Each destination has its own delivery result.",
    sections: [
      [
        "If the sender times out",
        "The request may already be stored. A retry can produce another delivery. Use a stable event ID from the provider and record it alongside the work you perform.",
      ],
      [
        "If a destination fails",
        "Inspect the response and attempt history in Activity. Check the retry policy for that destination. Before replaying, confirm that the original attempt did not already make the change.",
      ],
      [
        "If history is missing",
        "Check the selected environment and time range, then check your plan’s retention and storage limits. Keep your own long-term records for reconciliation.",
      ],
    ],
  },
  support: {
    title: "Support and incident reporting · Durablehooks",
    heading: "Support and incidents",
    description:
      "Email hello@durablehooks.com for help with a delivery, your account or billing.",
    sections: [
      [
        "Report an incident",
        "Include the first failure time in UTC, whether it is ongoing, the affected feature and the impact. Include a request ID and HTTP status if available.",
      ],
      [
        "Keep sensitive data private",
        "Leave out payloads, full webhook URLs, headers, keys, checkout links and payment details. Redact screenshots before sharing.",
      ],
      [
        "Report a vulnerability",
        "Use the private security form below. Describe what happened, how to reproduce it with test data and the possible impact. Avoid public issues.",
      ],
    ],
  },
  // Newest first. Use the merge date and describe a change a customer can try.
  changelog: {
    title: "Changelog · Durablehooks",
    heading: "Changelog",
    description: "Product changes by date merged.",
    sections: [
      [
        "13 December 2026 · Keep a test URL",
        "Sign up from a temporary inbox to keep its webhook URL. New requests go to your workspace. Temporary history still expires after one hour.",
      ],
      [
        "13 December 2026 · Outgoing webhooks",
        "Send signed events to customer endpoints and inspect failed deliveries in Activity under Outgoing.",
      ],
    ],
  },
  privacy: {
    title: "Privacy notice · Durablehooks",
    heading: "Privacy notice",
    description:
      "How we use account information and webhook data, how long we keep it and how to exercise your privacy rights.",
    sections: [
      [
        "Who handles your data",
        "Durablehooks, based in the United Kingdom, operates the hosted service at durablehooks.com. We decide how to use account, support and service information. When a customer directs us to handle webhook data on their behalf, they decide what to send, where it goes and why. If you use a self-hosted instance, contact its operator.",
      ],
      [
        "Accounts and service operations",
        "We use your name, email, authentication records, workspace memberships, settings and correspondence to provide the service, support you and manage subscriptions under our agreement. We receive these from you, your workspace and providers you connect. We use IP addresses, security logs and usage counts to prevent abuse, investigate errors and protect the service in our legitimate interests. We keep records required for tax and accounting to meet legal obligations.",
      ],
      [
        "What passes through a webhook",
        "Requests may include personal data in the URL, headers and body. We store requests, routing and signature results, delivery attempts and responses so your team can inspect and replay them. People with workspace access and services you connect may receive this information. Only send data you are authorised to share. Use synthetic data for temporary inboxes and local tests.",
      ],
      [
        "How long we keep information",
        "Temporary test history expires after one hour, even if you keep the URL. Only new requests enter your workspace. On hosted plans, history is normally kept for up to 3 days on Free, 30 on Pro or 90 on Scale. Pending deliveries can last longer and storage limits can shorten history. Held requests last up to seven days or the shorter plan window. During preview, history without a plan may remain until deletion or the storage limit. Usage totals and issue summaries can outlast request history.",
        "We keep account records while you use our service. After closure we keep only what we need to meet legal obligations, settle disputes, prevent abuse and complete deletion. We review support and security records against those purposes.",
      ],
      [
        "Service providers and transfers",
        "Cloudflare hosts the service and sends account emails. Polar handles checkout and payment details. We receive billing references and subscription status. Google Fonts serves site fonts. We use Slack for operational notifications, which may include account and workspace details. Providers may process information outside your country. Where required, we use recognised adequacy decisions or contractual safeguards. Contact us for details or a copy of applicable safeguards.",
      ],
      [
        "Service statistics",
        "To improve the service, we send PostHog hourly totals for page requests, signups, connections, first successful deliveries, webhook receipts, failed deliveries and subscription conversions. These totals contain no visitor or account identifiers. We rely on our legitimate interest in improving reliability and setup. Choose Opt out below to exclude future page requests and connection actions from this browser. A preference cookie remembers this for one year. We also honour Global Privacy Control for those counts. Account, delivery and billing totals come from service records independently of browser preferences.",
      ],
      [
        "Cookies and optional analytics",
        "Essential cookies keep you signed in and let you read your temporary inbox. We store your analytics choice in your browser. Only if you allow browser analytics do we use a persistent random browser identifier with PostHog in the EU to understand which features people use, where setup fails and how to improve the service. We record page types, feature actions and outcomes. On supported pages we record the name of a recognized search or AI service that referred you. We never send the referring URL or search terms to analytics. We do not record sessions or send webhook contents, form values or secrets to analytics. You can change your choice on this page.",
      ],
      [
        "Your choices and rights",
        "You can ask for access, correction, deletion, restriction or a portable copy of your information. You can object to processing based on legitimate interests or withdraw consent at any time without affecting earlier processing. Depending on where you live, you may also complain to your local data protection authority, including the UK Information Commissioner’s Office. For a webhook sent by another business, contact that business first. We can help it respond.",
      ],
    ],
  },
  terms: {
    title: "Terms of service · Durablehooks",
    heading: "Terms of service",
    description:
      "The agreement for using hosted Durablehooks, including acceptable use, delivery, paid plans and cancellation.",
    sections: [
      [
        "Using Durablehooks",
        "These terms are between you and Durablehooks, based in the United Kingdom. They apply to the hosted service at durablehooks.com, including temporary inboxes. By using it you agree to these terms. If you use it for an organisation, you must have authority to accept on its behalf. The licences shipped with our software apply separately to self-hosting and the CLI.",
      ],
      [
        "Your account and endpoints",
        "Keep your credentials secure and grant access only to authorised people. You are responsible for your workspace, destinations and usage. Tell us promptly if you suspect unauthorised access. Only send requests to endpoints you are entitled to use.",
      ],
      [
        "Your data",
        "You retain your rights in your content. You authorise us and our service providers to store, process and deliver it as needed to operate and secure the service. You are responsible for having the rights and permissions required to share it, including personal data. Use temporary inboxes only for test data.",
      ],
      [
        "Acceptable use",
        "Do not send spam, malicious traffic or unlawful content, probe other people’s systems, evade limits, interfere with the service or access data without permission. We may limit or suspend access to protect users, comply with law or address a breach. Where practical we will explain why and give you a chance to resolve the issue.",
      ],
      [
        "Delivery and retention",
        "A successful intake response confirms acceptance. Your application must check signatures, handle duplicates and monitor failures. Retries and replays can repeat an action. Keep independent backups. History expires, and reaching storage or plan limits can remove old data or stop new requests. We do not guarantee uninterrupted service or a particular delivery time.",
      ],
      [
        "Prices, renewal and cancellation",
        "Paid plans renew monthly per workspace until cancelled. Polar processes payment. Prices are in US dollars before applicable tax. Each started 64 KiB of a request counts once per destination, with a minimum of one destination even when none match. New deliveries count even if they fail. Automatic retries and replaying an existing delivery are free. Paid usage above your allowance is charged proportionally and late usage may appear on a later invoice.",
        "Upgrades apply immediately with a prorated charge. Downgrades take effect at renewal. To cancel, the billing owner opens Settings → Usage → Manage billing and cancels in Polar. Access continues until the end of the paid period, then Free limits apply. Keep a copy of history you need before your plan changes. Contact us with the invoice reference for billing errors or refund requests. Your statutory rights are unaffected.",
      ],
      [
        "Ending service and changes",
        "Contact support to request account or workspace deletion. Where enabled, sole owners can also delete a workspace in Settings → General. You can delete your account at the same time if you have no other memberships. Cancel paid subscriptions separately and export anything you need before closure. Charges already incurred remain due. We will give reasonable notice of material changes to these terms or pricing where practicable. If you disagree you may stop using the service and cancel before the change takes effect.",
      ],
      [
        "Responsibility",
        "To the extent permitted by law, we exclude liability for indirect losses and lost profits. Nothing in these terms excludes liability that the law does not allow us to exclude or limits mandatory consumer protections.",
      ],
    ],
  },
} as const;
