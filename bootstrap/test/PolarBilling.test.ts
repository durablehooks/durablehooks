import { expect, test } from "bun:test";
import * as Core from "@alchemy.run/test/Core";
import * as Polar from "@durablehooks/polar/Polar";
import { ConfigProvider, Effect, Exit, Redacted } from "effect";
import { PolarBilling, PolarBillingProvider } from "../src/PolarBilling.ts";
import { credentials, inspect, type Send } from "../src/PolarCatalog.ts";

const setup = "polar_oat_provision";
const access = "polar_oat_runtime";
const tokens = { setup: Redacted.make(setup), access: Redacted.make(access) };
const signing = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const run = Effect.runPromise;
type Row = Record<string, unknown>;
const fake = (apiOrigin = "https://api.polar.sh") => {
  const org = {
    id: "org",
    feature_settings: { member_model_enabled: true },
    subscription_settings: { allow_multiple_subscriptions: false },
    customer_portal_settings: { subscription: { update_plan: false } },
  };
  const meters: Row[] = [];
  const products: Row[] = [];
  const endpoints: Row[] = [];
  const writes: string[] = [];
  const api = {
    org,
    meters,
    products,
    endpoints,
    writes,
    runtime: "org",
    interrupt: false,
  };
  const send: Send = async (url, init) => {
    const { origin, pathname, searchParams } = new URL(url);
    const headers = new Headers(init.headers);
    const token = headers.get("Authorization");
    if (
      origin !== apiOrigin ||
      headers.get("Polar-Version") !== "2026-10" ||
      init.redirect !== "manual"
    )
      return new Response(null, { status: 400 });
    const page = (items: readonly unknown[]) =>
      Response.json({ items, pagination: { max_page: 1 } });
    if (token === "Bearer " + access && pathname === "/v1/organizations/")
      return page([{ id: api.runtime }]);
    if (token !== "Bearer " + setup) return new Response(null, { status: 403 });
    if (pathname === "/v1/organizations/") return page([org]);
    const rows =
      pathname === "/v1/meters/"
        ? meters
        : pathname === "/v1/products/"
          ? products
          : pathname === "/v1/webhooks/endpoints"
            ? endpoints
            : undefined;
    if (!rows) return new Response(null, { status: 404 });
    if (init.method === "GET") {
      const i = Number(searchParams.get("page"));
      return Response.json({
        items: rows.slice(i - 1, i),
        pagination: { max_page: rows.length },
      });
    }
    if (init.method !== "POST" || typeof init.body !== "string")
      return new Response(null, { status: 405 });
    const body = (await new Response(init.body).json()) as Row;
    writes.push(pathname);
    const row: Row = {
      ...body,
      organization_id: org.id,
      id: (rows === meters ? "m" : "p") + rows.length,
    };
    if (rows === products)
      Object.assign(row, {
        is_archived: false,
        trial_interval: null,
        meter_interval: null,
        benefits: [],
        recurring_interval_count: 1,
        prices: (body.prices as Row[]).map((p) => ({
          ...p,
          is_archived: false,
          cap_amount: null,
        })),
      });
    if (rows === endpoints)
      Object.assign(row, { enabled: true, secret: signing });
    rows.push(row);
    if (api.interrupt) {
      api.interrupt = false;
      throw new Error("transport details " + setup);
    }
    return Response.json(row, { status: 201 });
  };
  return { api, send, plan: () => run(inspect(tokens, send)) };
};

test("planning only reads, applying twice creates two meters, two products and one webhook", async () => {
  const { api, plan } = fake();
  const first = await plan();
  expect(api.writes).toHaveLength(0);
  const created = await run(first.apply);
  expect(api.meters.map((m) => m.filter)).toEqual(
    ["durablehooks_pro_overage", "durablehooks_scale_overage"].map((value) => ({
      conjunction: "and",
      clauses: [{ property: "name", operator: "eq", value }],
    })),
  );
  expect(api.meters.map((m) => m.aggregation)).toEqual(
    Array(2).fill({ func: "sum", property: "quantity" }),
  );
  for (const [index, amount] of [2900, 24900].entries()) {
    const common = { price_currency: "usd", tax_behavior: "exclusive" };
    expect(api.products[index]).toMatchObject({
      visibility: "private",
      recurring_interval: "month",
      prices: [
        { ...common, amount_type: "fixed", price_amount: amount },
        {
          ...common,
          amount_type: "metered_unit",
          meter_id: "m0",
          unit_amount: "0.008",
        },
        {
          ...common,
          amount_type: "metered_unit",
          meter_id: "m1",
          unit_amount: "0.006",
        },
      ],
    });
  }
  expect(api.endpoints).toHaveLength(1);
  expect(api.endpoints[0]).toMatchObject({
    url: "https://api.durablehooks.com/v1/billing/polar",
    api_version: "2026-10",
    format: "raw",
  });
  expect(api.endpoints[0]?.events).toContain("subscription.revoked");
  expect(Redacted.value(created.signing)).toBe(signing);
  expect(JSON.stringify(created)).not.toContain(signing);
  const next = await plan();
  expect(next.missing).toEqual([]);
  expect((await run(next.apply)).catalog).toBe(created.catalog);
  expect(api.writes).toHaveLength(5);
  const settings = await run(
    Polar.settings.pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({
          env: {
            DURABLEHOOKS_POLAR_CATALOG: created.catalog,
            DURABLEHOOKS_POLAR_ACCESS_TOKEN: access,
            DURABLEHOOKS_POLAR_SANDBOX: "false",
          },
        }),
      ),
    ),
  );
  expect(settings).toMatchObject({
    organization: "org",
    products: { pro: "p0", scale: "p1" },
    sandbox: false,
  });
});

test("a lost response leaves no duplicate on the next run and leaks no token", async () => {
  const { api, plan } = fake();
  api.interrupt = true;
  const error = await run(Effect.flip((await plan()).apply));
  expect(error.message).not.toContain(setup);
  expect(api.meters).toHaveLength(1);
  await run((await plan()).apply);
  expect(api.meters).toHaveLength(2);
  expect(api.writes).toHaveLength(5);
});

test("drift, duplicate or missing ownership and incompatible settings stop setup before any more writes", async () => {
  for (const corrupt of [
    (a: ReturnType<typeof fake>["api"]) => {
      (a.products[1]?.prices as Row[])[0]!.price_amount = 29;
    },
    (a: ReturnType<typeof fake>["api"]) => {
      a.meters.push({ ...a.meters[1] });
    },
    (a: ReturnType<typeof fake>["api"]) => {
      a.products[0]!.metadata = {};
    },
    (a: ReturnType<typeof fake>["api"]) => {
      a.meters[1]!.aggregation = { func: "count" };
    },
    (a: ReturnType<typeof fake>["api"]) => {
      a.org.customer_portal_settings.subscription.update_plan = true;
    },
    (a: ReturnType<typeof fake>["api"]) => {
      a.endpoints[0]!.enabled = false;
    },
    (a: ReturnType<typeof fake>["api"]) => {
      a.runtime = "different";
    },
  ]) {
    const { api, plan, send } = fake();
    await run((await plan()).apply);
    corrupt(api);
    const failure = await run(Effect.flip(inspect(tokens, send)));
    expect(failure.message).not.toContain(signing);
    expect(api.writes).toHaveLength(5);
  }
});
test("an unrelated bootstrap needs neither token, and one shared or partial token is refused", async () => {
  expect(await run(credentials("", ""))).toBeUndefined();
  for (const pair of [
    [setup, ""],
    ["", access],
    [access, access],
    ["bad", access],
  ] as const) {
    const error = await run(Effect.flip(credentials(pair[0], pair[1])));
    expect(error.message).not.toContain("polar_oat_");
  }
});

test("one sandbox access token works locally but cannot configure a live deployment", async () => {
  const { send, api } = fake("https://sandbox-api.polar.sh");
  const shared = await run(credentials("", setup, "sandbox"));
  expect(shared).toBeDefined();
  if (!shared) throw new Error("Expected sandbox credentials");
  expect(Redacted.value(shared.access)).toBe(setup);
  const plan = await run(inspect(shared, send, "https://local.example"));
  expect(plan.missing).toHaveLength(5);
  expect(api.writes).toHaveLength(0);
  expect(await run(Effect.flip(credentials("", setup)))).toBeDefined();
  const refused = await run(
    Effect.flip(
      inspect(shared, () => {
        throw new Error("No live calls expected");
      }),
    ),
  );
  expect(refused.message).toContain("distinct");
});

test("the Alchemy resource survives runs without credentials and refuses switching organizations", async () => {
  const { api, send, plan } = fake();
  let enabled = false;
  const engine = {
    providers: PolarBillingProvider(
      Effect.sync(() => (enabled ? tokens : undefined)),
      send,
    ),
  };
  const stack = Core.scratchStack(engine, "polar-billing");
  const deploy = async () => {
    const input = enabled ? await plan() : undefined;
    const declaration = Effect.gen(function* () {
      const billing = yield* PolarBilling("PolarBilling", {
        organization: input?.organization ?? "",
        missing: input?.missing ?? [],
      });
      return billing.catalog;
    });
    return Core.run(Effect.exit(stack.deploy(declaration)), engine);
  };
  expect(await deploy()).toMatchObject({ _tag: "Success", value: "" });
  enabled = true;
  const first = await deploy();
  expect(first).toMatchObject({
    _tag: "Success",
    value: JSON.stringify({
      organization: "org",
      products: { pro: "p0", scale: "p1" },
    }),
  });
  enabled = false;
  expect(await deploy()).toEqual(first);
  enabled = true;
  // The same organization cannot silently replace an existing product.
  api.products[1]!.id = "replacement";
  expect(Exit.isFailure(await deploy())).toBe(true);
  api.products.pop();
  expect(Exit.isFailure(await deploy())).toBe(true);
  expect(api.writes).toHaveLength(5);
  api.org.id = api.runtime = "other";
  api.meters.length = api.products.length = api.endpoints.length = 0;
  expect(Exit.isFailure(await deploy())).toBe(true);
  expect(api.writes).toHaveLength(5);
});

test("sandbox setup uses only the sandbox API and refuses the live webhook destination", async () => {
  const { api, send } = fake("https://sandbox-api.polar.sh");
  for (const url of [
    "",
    "http://localhost",
    "https://api.durablehooks.com",
    "https://durablehooks.com",
    "https://local.example/path",
  ]) {
    expect(
      Exit.isFailure(await Effect.runPromiseExit(inspect(tokens, send, url))),
    ).toBe(true);
  }
  expect(api.writes).toHaveLength(0);
  const plan = await run(inspect(tokens, send, "https://local.example"));
  await run(plan.apply);
  expect(api.endpoints[0]?.url).toBe("https://local.example/v1/billing/polar");
});
