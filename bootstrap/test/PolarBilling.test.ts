import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandbox } from "../polar-sandbox.ts";
import * as Core from "@alchemy.run/test/Core";
import * as Polar from "@durablehooks/polar/Polar";
import { ConfigProvider, Effect, Exit, Redacted } from "effect";
import { PolarBilling, PolarBillingProvider } from "../src/PolarBilling.ts";
import {
  cleanupSandbox,
  credentials,
  inspect,
  type Send,
} from "../src/PolarCatalog.ts";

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
    shared: false,
    denied: "",
    invalid: false,
    probes: [] as string[],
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
    if (init.method !== "GET" && init.method !== "DELETE" && !init.body) {
      if (token !== "Bearer " + (api.shared ? setup : access))
        return new Response(null, { status: 401 });
      const scope = new Map([
        ["POST /v1/customers/", "customers:write"],
        ["POST /v1/checkouts/", "checkouts:write"],
        ["POST /v1/customer-sessions/", "customer_sessions:write"],
        ["POST /v1/events/ingest", "events:write"],
        [
          "PATCH /v1/subscriptions/00000000-0000-4000-8000-000000000000",
          "subscriptions:write",
        ],
      ]).get(init.method + " " + pathname);
      if (!scope) return new Response(null, { status: 404 });
      api.probes.push(scope);
      if (scope === api.denied) return new Response(access, { status: 403 });
      return Response.json(
        {
          detail: [
            {
              type: "missing",
              loc: [api.invalid ? "header" : "body"],
              msg: "Field required",
            },
          ],
        },
        { status: 422 },
      );
    }
    if (token !== "Bearer " + setup) return new Response(null, { status: 403 });
    if (pathname === "/v1/organizations/") return page([org]);
    if (init.method === "DELETE") {
      const index = endpoints.findIndex(
        (e) =>
          typeof e.id === "string" &&
          pathname === "/v1/webhooks/endpoints/" + e.id,
      );
      if (index < 0) return new Response(null, { status: 404 });
      endpoints.splice(index, 1);
      return new Response(null, { status: 204 });
    }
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
  api.shared = true;
  const shared = await run(credentials("", setup, "sandbox"));
  expect(shared).toBeDefined();
  if (!shared) throw new Error("Expected sandbox credentials");
  expect(Redacted.value(shared.access)).toBe(setup);
  const plan = await run(inspect(shared, send, "https://local.example"));
  expect(plan.missing).toHaveLength(5);
  expect(api.writes).toHaveLength(0);
  await run(plan.apply);
  expect(api.endpoints).toHaveLength(1);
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
      events: Polar.events,
    }),
  });
  enabled = false;
  expect(await deploy()).toEqual(first);
  enabled = true;
  const original = api.endpoints.pop()!;
  expect(Exit.isFailure(await deploy())).toBe(true);
  expect(api.writes).toHaveLength(5);
  api.endpoints.push(original);
  api.denied = "checkouts:write";
  expect(Exit.isFailure(await deploy())).toBe(true);
  api.denied = "";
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

test("apply requires every runtime write scope before provisioning, even for the right organization", async () => {
  for (const denied of [
    "customers:write",
    "checkouts:write",
    "subscriptions:write",
    "customer_sessions:write",
    "events:write",
  ]) {
    const { api, plan } = fake();
    api.denied = denied;
    const first = await plan();
    expect(api.probes).toEqual([]);
    const error = await run(Effect.flip(first.apply));
    expect(error.message).toContain(denied);
    expect(error.message).not.toContain(access);
    expect(api.writes).toEqual([]);
  }
  const { api, plan } = fake();
  api.invalid = true;
  expect(
    Exit.isFailure(await Effect.runPromiseExit((await plan()).apply)),
  ).toBe(true);
  expect(api.writes).toEqual([]);
});

test("a migrated test catalog keeps both existing meter filters and refuses ambiguous events", async () => {
  const read = (events: unknown) =>
    Effect.runPromiseExit(
      Polar.settings.pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv({
            env: {
              DURABLEHOOKS_POLAR_CATALOG: JSON.stringify({
                organization: "org",
                products: { pro: "p0", scale: "p1" },
                events,
              }),
              DURABLEHOOKS_POLAR_ACCESS_TOKEN: access,
            },
          }),
        ),
      ),
    );
  const events = { pro: "old_pro", scale: "old_scale" };
  const migrated = await read(events);
  expect(migrated).toMatchObject({ _tag: "Success", value: { events } });
  if (!Exit.isSuccess(migrated) || !migrated.value)
    throw new Error("Missing catalog");
  const names: string[] = [];
  const provider = Polar.make(migrated.value, async (_, init) => {
    const { events } = (await new Response(init.body).json()) as {
      events: { name: string }[];
    };
    names.push(...events.map((e) => e.name));
    return Response.json({ inserted: 1, duplicates: 0 });
  });
  for (const plan of ["pro", "scale"] as const)
    await run(provider.push("team", plan, plan, 1));
  expect(names).toEqual(["old_pro", "old_scale"]);
  for (const invalid of [
    undefined,
    { pro: "same", scale: "same" },
    { pro: "", scale: "valid" },
  ])
    expect(Exit.isFailure(await read(invalid))).toBe(true);
});

test("a failed local stack keeps simulator and setup token out and removes the sandbox webhook", async () => {
  const { api, send } = fake("https://sandbox-api.polar.sh");
  const root = mkdtempSync(join(tmpdir(), "polar-stack-"));
  try {
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
    writeFileSync(
      join(root, ".env"),
      "DURABLEHOOKS_POLAR_SIMULATOR=http://127.0.0.1:9876\n",
    );
    writeFileSync(
      join(root, "node_modules", ".bin", "alchemy"),
      `
      const env = process.env;
      const clean = !env.DURABLEHOOKS_POLAR_SIMULATOR && !env.DURABLEHOOKS_POLAR_SETUP_TOKEN &&
        env.DURABLEHOOKS_POLAR_ACCESS_TOKEN && env.DURABLEHOOKS_POLAR_WEBHOOK_SECRET;
      process.exit(clean ? 12 : 13);
    `,
    );
    const status = await run(
      sandbox(
        root,
        ["https://local.example"],
        {
          DURABLEHOOKS_POLAR_SIMULATOR: "http://127.0.0.1:9876",
          DURABLEHOOKS_POLAR_ACCESS_TOKEN: access,
          DURABLEHOOKS_POLAR_SETUP_TOKEN: setup,
        },
        send,
      ),
    );
    expect(status).toBe(12);
    expect(api.endpoints).toHaveLength(0);
    expect(api.products).toHaveLength(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("sandbox cleanup refuses unrelated or replaced hooks and safely repeats after an interruption", async () => {
  const { api, send } = fake("https://sandbox-api.polar.sh");
  const origin = "https://local.example";
  const plan = await run(inspect(tokens, send, origin));
  const configured = await run(plan.apply);
  const owned = api.endpoints[0]!;
  const manual = { ...owned, id: "other", name: "manual" };
  api.endpoints[0] = manual;
  expect(
    Exit.isFailure(
      await Effect.runPromiseExit(cleanupSandbox(tokens, origin, send)),
    ),
  ).toBe(true);
  api.endpoints[0] = { ...owned, id: "replacement" };
  expect(
    Exit.isFailure(
      await Effect.runPromiseExit(
        cleanupSandbox(tokens, origin, send, configured.webhookId),
      ),
    ),
  ).toBe(true);
  api.endpoints.push({
    ...manual,
    url: "https://other.example/v1/billing/polar",
  });
  expect(api.endpoints).toHaveLength(2);
  for (let i = 0; i < 2; i++) await run(cleanupSandbox(tokens, origin, send));
  expect(api.endpoints.map((h) => h.id)).toEqual(["other"]);
});
