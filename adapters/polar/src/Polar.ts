/** Polar 2026-10. Never include request headers, session URLs or response
 * bodies in errors. The hosted portal is scoped to one customer and member. */
import {
  PaymentFailure,
  PaymentProvider,
} from "@durablehooks/billing/application/PaymentProvider";
import type { Paid } from "@durablehooks/billing/domain/Subscription";
import {
  Config,
  DateTime,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";

export const events = {
  pro: "durablehooks_pro_overage",
  scale: "durablehooks_scale_overage",
} as const;
const Identifier = Schema.NonEmptyString.check(Schema.isTrimmed());
export const Catalog = Schema.Struct({
  organization: Identifier,
  products: Schema.Struct({ pro: Identifier, scale: Identifier }),
  events: Schema.Struct({ pro: Identifier, scale: Identifier }),
}).check(
  Schema.makeFilter(
    ({ products }) =>
      products.pro !== products.scale || "Polar products must be distinct",
  ),
  Schema.makeFilter(
    ({ events }) =>
      events.pro !== events.scale || "Polar events must be distinct",
  ),
);

export interface Settings {
  readonly token: Redacted.Redacted<string>;
  readonly organization: string;
  readonly products: Record<Paid, string>;
  readonly events: Record<Paid, string>;
  readonly sandbox: boolean;
  readonly simulator?: string | undefined;
}
export const settings = Effect.gen(function* () {
  const token = yield* Config.option(
    Config.Redacted("DURABLEHOOKS_POLAR_ACCESS_TOKEN"),
  );
  if (Option.isNone(token)) return undefined;
  const { organization, products, events } = yield* Config.schema(
    Schema.fromJsonString(Catalog),
    "DURABLEHOOKS_POLAR_CATALOG",
  );
  const sandbox = yield* Config.Boolean("DURABLEHOOKS_POLAR_SANDBOX").pipe(
    Config.withDefault(true),
  );
  const simulator = Option.getOrUndefined(
    yield* Config.option(Config.String("DURABLEHOOKS_POLAR_SIMULATOR")),
  );
  if (simulator && Redacted.value(token.value) !== "test-token")
    return yield* Effect.die("Polar simulator only accepts the test token");
  return {
    token: token.value,
    organization,
    products,
    events,
    sandbox,
    simulator,
  };
});
const Id = Schema.NonEmptyString;
const Customer = Schema.Struct({
  id: Id,
  external_id: Id,
  organization_id: Id,
  type: Schema.Literal("team"),
});
const Subscription = Schema.Struct({
  id: Id,
  customer_id: Id,
  product_id: Id,
  status: Schema.String,
  ended_at: Schema.optionalKey(Schema.NullOr(Schema.DateTimeUtcFromString)),
  current_period_start: Schema.DateTimeUtcFromString,
  current_period_end: Schema.DateTimeUtcFromString,
  cancel_at_period_end: Schema.Boolean,
  pending_update: Schema.NullOr(
    Schema.Struct({ product_id: Schema.NullOr(Id) }),
  ),
});

const failure = (operation: string) => new PaymentFailure({ operation });
export const make = (
  config: Settings,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
): PaymentProvider["Service"] => {
  const origin =
    config.simulator ??
    (config.sandbox ? "https://sandbox-api.polar.sh" : "https://api.polar.sh");
  const hosted =
    config.simulator ??
    (config.sandbox ? "https://sandbox.polar.sh" : "https://polar.sh");
  const request = <S extends Schema.Decoder<unknown>>(
    operation: string,
    schema: S,
    path: string,
    body?: unknown,
    method = body ? "POST" : "GET",
  ) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await send(origin + "/v1/" + path, {
          signal,
          redirect: "manual",
          method,
          headers: {
            Authorization: "Bearer " + Redacted.value(config.token),
            "Polar-Version": "2026-10",
            "Content-Type": "application/json",
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (operation === "lookup" && response.status === 404)
          return Schema.decodeUnknownSync(schema)(null);
        if (!response.ok) throw failure(operation);
        return Schema.decodeUnknownSync(schema)(await response.json());
      },
      catch: () => failure(operation),
    }).pipe(
      Effect.timeout("12 seconds"),
      Effect.mapError(() => failure(operation)),
    );
  const hostedUrl = (url: string) =>
    Effect.try({
      try: () => {
        if (new URL(url).origin !== hosted) throw failure("host");
        return url;
      },
      catch: () => failure("host"),
    });
  const plan = (id: string) =>
    id === config.products.pro
      ? "pro"
      : id === config.products.scale
        ? "scale"
        : null;
  const customer = Effect.fn("Polar.customer")(function* (
    workspace: string,
    email: string,
    userId: string,
  ) {
    const existing = yield* request(
      "lookup",
      Schema.NullOr(Customer),
      "customers/external/" + encodeURIComponent(workspace),
    );
    const row =
      existing ??
      (yield* request("customer", Customer, "customers/", {
        type: "team",
        external_id: workspace,
        name: "Durablehooks workspace " + workspace,
        owner: { email, external_id: workspace + "-" + userId },
      }));
    if (
      row.external_id !== workspace ||
      row.organization_id !== config.organization
    )
      return yield* failure("identity");
    return row.id;
  });
  return PaymentProvider.of({
    customer,
    checkout: (customerId, name, web, existing) =>
      request(
        "checkout",
        Schema.Struct({
          id: Id,
          url: Id,
          customer_id: Id,
          status: Schema.Literal("open"),
          product_id: Id,
          organization_id: Id,
        }),
        "checkouts/" + (existing ? encodeURIComponent(existing) : ""),
        existing
          ? undefined
          : {
              customer_id: customerId,
              products: [config.products[name]],
              currency: "usd",
              allow_trial: false,
              allow_discount_codes: false,
              success_url: web + "/app",
              return_url: web + "/app",
            },
      ).pipe(
        Effect.flatMap((c) =>
          c.customer_id === customerId &&
          c.product_id === config.products[name] &&
          c.organization_id === config.organization &&
          (!existing || c.id === existing)
            ? hostedUrl(c.url).pipe(Effect.map((url) => ({ id: c.id, url })))
            : Effect.fail(failure("identity")),
        ),
      ),
    portal: (workspace, userId, web) =>
      request(
        "portal",
        Schema.Struct({ customer_portal_url: Id }),
        "customer-sessions/",
        {
          external_customer_id: workspace,
          external_member_id: workspace + "-" + userId,
          return_url: web + "/app",
        },
      ).pipe(Effect.flatMap((c) => hostedUrl(c.customer_portal_url))),
    change: (sub, name) =>
      request(
        "change",
        Subscription,
        "subscriptions/" + encodeURIComponent(sub.id),
        {
          product_id: config.products[name],
          proration_behavior: name === "scale" ? "invoice" : "next_period",
        },
        "PATCH",
      ).pipe(Effect.asVoid),
    current: Effect.fn("Polar.current")(function* (
      customerId,
      workspace,
      previous?: string,
    ) {
      const c = yield* request(
        "customer",
        Customer,
        "customers/" + encodeURIComponent(customerId),
      );
      if (
        c.external_id !== workspace ||
        c.organization_id !== config.organization
      )
        return yield* failure("identity");
      const rows = yield* request(
        "subscriptions",
        Schema.Struct({
          items: Schema.Array(Subscription),
          pagination: Schema.Struct({ max_page: Schema.Int }),
        }),
        "subscriptions/?customer_id=" +
          encodeURIComponent(customerId) +
          "&limit=100",
      );
      const live = rows.items.filter(
        (x) =>
          x.status !== "unpaid" &&
          x.status !== "canceled" &&
          x.status !== "incomplete_expired",
      );
      if (live.length > 1 || rows.pagination.max_page > 1)
        return yield* failure("multiple subscriptions");
      const s = live[0];
      if (!s) {
        const ended = rows.items.find(
          (x) => x.id === previous && x.customer_id === customerId,
        );
        if (previous && !ended) return yield* failure("subscription missing");
        return {
          subscription: null,
          endedAt: ended?.ended_at
            ? DateTime.toEpochMillis(ended.ended_at)
            : null,
        };
      }
      if (previous && previous !== s.id)
        return yield* failure("replacement on retired team");
      const name = plan(s.product_id);
      const next = s.pending_update?.product_id
        ? plan(s.pending_update.product_id)
        : null;
      const start = DateTime.toEpochMillis(s.current_period_start);
      const end = DateTime.toEpochMillis(s.current_period_end);
      if (
        !name ||
        s.customer_id !== customerId ||
        end <= start ||
        (s.status !== "active" && s.status !== "past_due") ||
        (s.pending_update?.product_id && !next)
      )
        return yield* failure("subscription");
      return {
        endedAt: null,
        subscription: {
          plan: name,
          id: s.id,
          status: s.status,
          start,
          end,
          cancel: s.cancel_at_period_end,
          next,
        },
      } as const;
    }),
    push: (customer, id, name, quantity) =>
      request(
        "usage",
        Schema.Struct({ inserted: Schema.Int, duplicates: Schema.Int }),
        "events/ingest",
        {
          events: [
            {
              name: config.events[name],
              customer_id: customer,
              external_id: id,
              metadata: { quantity },
            },
          ],
        },
      ).pipe(
        Effect.flatMap((r) =>
          r.inserted + r.duplicates === 1
            ? Effect.void
            : Effect.fail(failure("usage")),
        ),
      ),
  });
};
export const layer = (config: Settings) =>
  Layer.succeed(PaymentProvider, make(config));
