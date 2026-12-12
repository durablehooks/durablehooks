/** Provision only on apply. Observe the entire catalog first, including
 * archived resources. Never replace a price, rotate a webhook or guess
 * which of two matching resources the live service uses. */
import { pro, scale } from "@durablehooks/billing/domain/Plan";
import { events } from "@durablehooks/polar/Polar";
import { Effect, Redacted, Schema } from "effect";
import { domain } from "./Domain.ts";

const apiVersion = "2026-10";
const sandbox = "https://sandbox-api.polar.sh";
const sandboxName = "Durablehooks local sandbox";
const production = `https://api.${domain}`;
export const setupToken = "DURABLEHOOKS_POLAR_SETUP_TOKEN";
export const accessToken = "DURABLEHOOKS_POLAR_ACCESS_TOKEN";
export const webhook = "subscription webhook";
const subscriptions = [
  "subscription.created",
  "subscription.active",
  "subscription.updated",
  "subscription.canceled",
  "subscription.uncanceled",
  "subscription.cycled",
  "subscription.revoked",
  "subscription.past_due",
];
const plans = { pro, scale };
const names = ["pro", "scale"] as const;
type Name = (typeof names)[number];
const title = { pro: "Pro", scale: "Scale" };
const meterName = (name: Name) => "Durablehooks " + title[name] + " overage";
const metadata = (name: Name) => ({ durablehooks_plan: name });

const Id = Schema.NonEmptyString;
const Organization = Schema.Struct({
  id: Id,
  feature_settings: Schema.NullOr(
    Schema.Struct({ member_model_enabled: Schema.optional(Schema.Boolean) }),
  ),
  subscription_settings: Schema.Struct({
    allow_multiple_subscriptions: Schema.Boolean,
  }),
  customer_portal_settings: Schema.Struct({
    subscription: Schema.Struct({ update_plan: Schema.Boolean }),
  }),
});
const resource = {
  id: Id,
  organization_id: Id,
  name: Schema.String,
  metadata: Schema.Struct({
    durablehooks_plan: Schema.optional(Schema.Unknown),
  }),
};
const Meter = Schema.Struct({
  ...resource,
  archived_at: Schema.optional(Schema.NullOr(Schema.String)),
  unit: Schema.String,
  filter: Schema.Unknown,
  aggregation: Schema.Unknown,
});
const Price = Schema.Struct({
  is_archived: Schema.Boolean,
  amount_type: Schema.String,
  price_currency: Schema.String,
  tax_behavior: Schema.NullOr(Schema.String),
  price_amount: Schema.optional(Schema.Number),
  meter_id: Schema.optional(Schema.String),
  cap_amount: Schema.optional(Schema.NullOr(Schema.Number)),
  unit_amount: Schema.optional(Schema.String),
});
const Product = Schema.Struct({
  ...resource,
  is_archived: Schema.Boolean,
  visibility: Schema.String,
  trial_interval: Schema.NullOr(Schema.String),
  recurring_interval: Schema.NullOr(Schema.String),
  recurring_interval_count: Schema.NullOr(Schema.Number),
  meter_interval: Schema.NullOr(Schema.String),
  prices: Schema.Array(Price),
  benefits: Schema.Array(Schema.Unknown),
});
const Endpoint = Schema.Struct({
  name: Schema.optional(Schema.NullOr(Schema.String)),
  id: Id,
  organization_id: Id,
  url: Id,
  api_version: Id,
  format: Id,
  events: Schema.Array(Schema.String),
  enabled: Schema.Boolean,
  secret: Id,
});
const Filter = Schema.Struct({
  conjunction: Schema.Literal("and"),
  clauses: Schema.Tuple([
    Schema.Struct({
      property: Schema.Literal("name"),
      operator: Schema.Literal("eq"),
      value: Id,
    }),
  ]),
});
const Quantity = Schema.Struct({
  func: Schema.Literal("sum"),
  property: Schema.Literal("quantity"),
});

export class SetupError extends Schema.TaggedError<SetupError>()(
  "PolarSetupError",
  {
    message: Schema.String,
  },
) {}
const problem = (message: string) => new SetupError({ message });
export type Send = (url: string, init: RequestInit) => Promise<Response>;
type Secret = Redacted.Redacted<string>;
export interface Credentials {
  readonly setup: Secret;
  readonly access: Secret;
}

export const credentials = (
  setup: string,
  access: string,
  mode: "production" | "sandbox" = "production",
) =>
  Effect.gen(function* () {
    if (!setup && !access) return undefined;
    const provisioning = mode === "sandbox" && !setup ? access : setup;
    if (
      !/^polar_oat_\S+$/.test(provisioning) ||
      !/^polar_oat_\S+$/.test(access) ||
      (mode === "production" && provisioning === access)
    )
      return yield* problem(
        mode === "sandbox"
          ? "Give a sandbox access token with setup permissions or supply a separate setup token too."
          : "Give distinct Polar organization tokens for setup and runtime, or omit both to leave billing alone.",
      );
    return {
      setup: Redacted.make(provisioning),
      access: Redacted.make(access),
    };
  });

// Organization tokens cannot use OAuth client introspection. Each of
// these routes requires a body. Polar checks permission before reporting
// the missing body. An unexpected response cannot authorize promotion.
const writes = [
  ["customers:write", "POST", "customers/"],
  ["checkouts:write", "POST", "checkouts/"],
  ["customer_sessions:write", "POST", "customer-sessions/"],
  [
    "subscriptions:write",
    "PATCH",
    "subscriptions/00000000-0000-4000-8000-000000000000",
  ],
  ["events:write", "POST", "events/ingest"],
] as const;
const MissingBody = Schema.Struct({
  detail: Schema.Tuple([
    Schema.Struct({
      loc: Schema.Tuple([Schema.Literal("body")]),
      type: Schema.Literal("missing"),
    }),
  ]),
});
const headers = (token: Secret) => ({
  Authorization: "Bearer " + Redacted.value(token),
  "Polar-Version": apiVersion,
  "Content-Type": "application/json",
});
const checkAccess = (token: Secret, send: Send, origin: string) =>
  Effect.forEach(
    writes,
    ([scope, method, path]) =>
      Effect.tryPromise({
        try: async (signal) => {
          const response = await send(origin + "/v1/" + path, {
            signal,
            method,
            redirect: "manual",
            headers: headers(token),
          });
          if (
            response.status !== 422 ||
            !Schema.is(MissingBody)(await response.json())
          )
            throw problem("Unexpected permission response");
        },
        catch: () =>
          problem(
            "Could not verify Polar runtime scope " +
              scope +
              ". Check the access token and API version.",
          ),
      }),
    { discard: true },
  );

/** HTTP and decoding errors contain neither credentials nor provider data. */
const client = (token: Secret, send: Send, origin: string) => {
  const request = <S extends Schema.Decoder<unknown>>(
    path: string,
    schema: S,
    body?: unknown,
  ) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await send(origin + "/v1/" + path, {
          signal,
          method: body ? "POST" : "GET",
          redirect: "manual",
          headers: headers(token),
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (!response.ok)
          throw problem(
            "Polar " +
              path +
              " returned HTTP " +
              response.status +
              ". Check token scopes and organization settings.",
          );
        return Schema.decodeUnknownSync(schema)(await response.json());
      },
      catch: (cause) =>
        cause instanceof SetupError
          ? cause
          : problem(
              "Could not read Polar " +
                path +
                ". Check connectivity and API version.",
            ),
    });
  const list = <S extends Schema.Decoder<unknown>>(path: string, schema: S) =>
    Effect.gen(function* () {
      const page = Schema.Struct({
        items: Schema.Array(schema),
        pagination: Schema.Struct({ max_page: Schema.Int }),
      });
      const rows: S["Type"][] = [];
      for (let i = 1; ; i++) {
        const data = yield* request(path + "?page=" + i + "&limit=100", page);
        rows.push(...data.items);
        if (i >= data.pagination.max_page) return rows;
      }
    });
  return { list, request };
};

type MeterRow = typeof Meter.Type;
type ProductRow = typeof Product.Type;
type Hook = typeof Endpoint.Type;
type Meters = Record<Name, MeterRow | undefined>;
const matches = (name: Name, row: MeterRow | ProductRow, label: string) =>
  row.metadata.durablehooks_plan === name || row.name === label;
const validMeter = (row: MeterRow, name: Name, org: string) => {
  const filter = Schema.decodeUnknownOption(Filter)(row.filter);
  return (
    row.organization_id === org &&
    row.metadata.durablehooks_plan === name &&
    !row.archived_at &&
    row.unit === "scalar" &&
    filter._tag === "Some" &&
    filter.value.clauses[0].value === events[name] &&
    Schema.is(Quantity)(row.aggregation)
  );
};
const price = (name: Name) =>
  String(Number(plans[name].overageCentsPer100k) / 100_000);
const validProduct = (
  row: ProductRow,
  name: Name,
  org: string,
  meters: Meters,
) => {
  const prices = row.prices.filter((p) => !p.is_archived);
  return (
    row.organization_id === org &&
    row.metadata.durablehooks_plan === name &&
    !row.is_archived &&
    row.visibility === "private" &&
    row.trial_interval === null &&
    row.recurring_interval === "month" &&
    row.recurring_interval_count === 1 &&
    row.meter_interval === null &&
    row.benefits.length === 0 &&
    prices.length === 3 &&
    prices.every(
      (p) => p.price_currency === "usd" && p.tax_behavior === "exclusive",
    ) &&
    prices.some(
      (p) =>
        p.amount_type === "fixed" &&
        p.price_amount === plans[name].monthlyCents,
    ) &&
    names.every(
      (n) =>
        meters[n] &&
        prices.some(
          (p) =>
            p.amount_type === "metered_unit" &&
            p.meter_id === meters[n]?.id &&
            p.cap_amount === null &&
            Number(p.unit_amount) === Number(price(n)),
        ),
    )
  );
};
const validHook = (row: Hook, org: string, webhookUrl: string) =>
  row.organization_id === org &&
  row.url === webhookUrl &&
  row.enabled &&
  row.api_version === apiVersion &&
  row.format === "raw" &&
  row.secret.startsWith("whsec_") &&
  subscriptions.every((event) => row.events.includes(event));

const unique = <T>(
  rows: readonly T[],
  valid: (row: T) => boolean,
  label: string,
) =>
  rows.length > 1 || (rows[0] && !valid(rows[0]))
    ? Effect.fail(
        problem(
          "Conflicting Polar " +
            label +
            ". Check for duplicate, archived or mismatched resources before retrying.",
        ),
      )
    : Effect.succeed(rows[0]);

const checkOrigin = (origin: string) =>
  URL.canParse(origin) &&
  new URL(origin).origin === origin &&
  origin.startsWith("https://") &&
  origin !== production &&
  origin !== "https://" + domain
    ? Effect.void
    : Effect.fail(
        problem(
          "Supply the public HTTPS origin forwarding the sandbox webhook to your local API.",
        ),
      );

/** Work even if the catalog drifted or startup lost the creation response.
 * Only an endpoint marked by this command at this exact URL is ours. */
export const cleanupSandbox = Effect.fn("Polar.cleanupSandbox")(function* (
  tokens: Credentials,
  origin: string,
  send: Send = fetch,
  expectedId?: string,
) {
  yield* checkOrigin(origin);
  const url = origin + "/v1/billing/polar";
  const rows = yield* client(tokens.setup, send, sandbox).list(
    "webhooks/endpoints",
    Endpoint,
  );
  const hook = yield* unique(
    rows.filter((h) => h.url === url),
    (h) => h.name === sandboxName && (!expectedId || h.id === expectedId),
    "sandbox webhook",
  );
  if (!hook) return;
  yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await send(
        sandbox + "/v1/webhooks/endpoints/" + encodeURIComponent(hook.id),
        {
          signal,
          method: "DELETE",
          redirect: "manual",
          headers: headers(tokens.setup),
        },
      );
      if (response.status !== 204 && response.status !== 404)
        throw problem("Unexpected delete response");
    },
    catch: () =>
      problem(
        "Check the sandbox webhook in Polar before releasing the tunnel.",
      ),
  });
});

/** Planning performs GETs only. A retry discovers even resources whose
 * creation succeeded just before a lost response. */
export const inspect = (
  tokens: Credentials,
  send: Send = fetch,
  sandboxOrigin?: string,
) =>
  Effect.gen(function* () {
    if (sandboxOrigin !== undefined) yield* checkOrigin(sandboxOrigin);
    if (
      !sandboxOrigin &&
      Redacted.value(tokens.setup) === Redacted.value(tokens.access)
    )
      return yield* problem(
        "Live Polar setup requires distinct setup and runtime tokens.",
      );
    const api = sandboxOrigin ? sandbox : "https://api.polar.sh";
    const webhookUrl = (sandboxOrigin ?? production) + "/v1/billing/polar";
    const { list, request } = client(tokens.setup, send, api);
    const orgs = yield* list("organizations/", Organization);
    const runtime = yield* client(tokens.access, send, api).list(
      "organizations/",
      Schema.Struct({ id: Id }),
    );
    const org = orgs[0];
    if (
      !org ||
      orgs.length !== 1 ||
      runtime.length !== 1 ||
      runtime[0]?.id !== org.id
    )
      return yield* problem(
        "Both Polar tokens must belong to the same single organization.",
      );
    if (
      !org.feature_settings?.member_model_enabled ||
      org.subscription_settings.allow_multiple_subscriptions ||
      org.customer_portal_settings.subscription.update_plan
    )
      return yield* problem(
        "Enable team customers and disable multiple subscriptions and portal plan switching in Polar.",
      );
    const organization = org.id;
    const meters = yield* list("meters/", Meter);
    const products = yield* list("products/", Product);
    const hooks = yield* list("webhooks/endpoints", Endpoint);
    const existing: Meters = { pro: undefined, scale: undefined };
    const known: Record<Name, ProductRow | undefined> = {
      pro: undefined,
      scale: undefined,
    };
    for (const n of names) {
      existing[n] = yield* unique(
        meters.filter((m) => matches(n, m, meterName(n))),
        (m) => validMeter(m, n, organization),
        title[n] + " meter",
      );
    }
    for (const n of names) {
      known[n] = yield* unique(
        products.filter((p) => matches(n, p, title[n])),
        (p) => validProduct(p, n, organization, existing),
        title[n] + " pricing",
      );
    }
    const endpoint = yield* unique(
      hooks.filter((h) => h.url === webhookUrl),
      (h) =>
        validHook(h, organization, webhookUrl) &&
        (!sandboxOrigin || h.name === sandboxName),
      "webhook",
    );
    const missing = [
      ...names.filter((n) => !existing[n]).map(meterName),
      ...names.filter((n) => !known[n]).map((n) => title[n]),
      ...(endpoint ? [] : [webhook]),
    ];
    const apply = Effect.gen(function* () {
      yield* checkAccess(tokens.access, send, api);
      const ready = { ...existing };
      for (const n of names) {
        const row =
          ready[n] ??
          (yield* request("meters/", Meter, {
            name: meterName(n),
            metadata: metadata(n),
            unit: "scalar",
            filter: {
              conjunction: "and",
              clauses: [{ property: "name", operator: "eq", value: events[n] }],
            },
            aggregation: { func: "sum", property: "quantity" },
          }));
        if (!validMeter(row, n, organization))
          return yield* problem("Unexpected Polar meter configuration.");
        ready[n] = row;
      }
      const ids = { pro: "", scale: "" };
      const usd = { price_currency: "usd", tax_behavior: "exclusive" };
      for (const n of names) {
        const row =
          known[n] ??
          (yield* request("products/", Product, {
            name: title[n],
            metadata: metadata(n),
            visibility: "private",
            recurring_interval: "month",
            prices: [
              {
                ...usd,
                amount_type: "fixed",
                price_amount: plans[n].monthlyCents,
              },
              ...names.map((key) => ({
                ...usd,
                amount_type: "metered_unit",
                meter_id: ready[key]?.id,
                unit_amount: price(key),
              })),
            ],
          }));
        if (!validProduct(row, n, organization, ready))
          return yield* problem("Unexpected Polar product pricing.");
        ids[n] = row.id;
      }
      const hook =
        endpoint ??
        (yield* request("webhooks/endpoints", Endpoint, {
          ...(sandboxOrigin ? { name: sandboxName } : {}),
          url: webhookUrl,
          api_version: apiVersion,
          format: "raw",
          events: subscriptions,
        }));
      if (!validHook(hook, organization, webhookUrl))
        return yield* problem("Unexpected Polar webhook configuration.");
      return {
        catalog: JSON.stringify({ organization, products: ids, events }),
        signing: Redacted.make(hook.secret),
        webhookId: hook.id,
      };
    });
    const existingCatalog =
      known.pro && known.scale
        ? JSON.stringify({
            organization,
            products: { pro: known.pro.id, scale: known.scale.id },
            events,
          })
        : undefined;
    return { organization, missing, existingCatalog, apply };
  });
