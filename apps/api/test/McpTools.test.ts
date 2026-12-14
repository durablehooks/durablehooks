/** Exercise the hosted tool boundary against a real environment in memory.
 * A browser preview must be inert, and every mutation must require its own grant. */
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { Effect } from "effect";
import * as ObjectHarness from "../../environment/test/support/ObjectHarness.ts";
import {
  routingTo,
  urlOf,
  routing,
} from "../../environment/test/support/Routes.ts";
import * as Destinations from "../../environment/test/support/Destinations.ts";
import { make } from "../src/McpTools.ts";
import { scopes } from "../src/McpScopes.ts";

const all = Object.keys(scopes);
const tools = (
  h: ObjectHarness.ObjectHarness,
  access: readonly string[] = all,
  protectedSource?: string,
) =>
  make(
    h.client,
    h.environmentId,
    "member",
    true,
    protectedSource,
    undefined,
    access,
  );

it.effect(
  "read grants expose only object-shaped summary tools, even when called by name",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const kit = tools(h, ["webhooks:read"]);
      for (const tool of tools(h).tools) {
        expect(tool.inputSchema).toMatchObject({
          type: "object",
          additionalProperties: false,
        });
        if (tool.scope !== "webhooks:read") {
          expect(tool.inputSchema.required).toContain("confirmed");
          expect(kit.tools.some((t) => t.name === tool.name)).toBeFalse();
        }
      }
      const sub = {
        recipient: "team",
        endpoint: "alerts",
        events: ["invoice.paid"],
        url: urlOf("customer"),
        confirmed: true,
      };
      yield* kit.preview("subscribe_endpoint", sub).pipe(Effect.flip);
      yield* kit.execute("subscribe_endpoint", sub, 0).pipe(Effect.flip);
      yield* tools(h).read("subscribe_endpoint", sub).pipe(Effect.flip);
      yield* kit
        .read("get_environment", { environmentId: "other" })
        .pipe(Effect.flip);
      expect((yield* h.client.getRouting()).version).toBe(0);
    }),
);

it.effect(
  "summary tools allow diagnosis without payloads, path, headers, response or destination URL",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const url = urlOf("private", "/private-address");
      yield* h.client.applyRouting(routingTo({ app: { url, retries: 0 } }));
      h.destinations.answer(
        url,
        Destinations.status(502, {
          body: "private-response",
          headers: { "x-debug": "private-value" },
        }),
      );
      const r = yield* h.receive("/stripe/private-path", {
        query: "private-query",
        headers: { "x-github-event": "private-event" },
        body: "private-body",
      });
      const deliveryId = r.deliveries[0]!;
      yield* h.settled(deliveryId);
      const kit = tools(h);
      for (const tool of kit.tools.filter((t) => t.scope === "webhooks:read")) {
        const result = yield* kit.read(
          tool.name,
          {
            preview_connection: {
              source: "orders",
              destination: "app",
              verify: "stripe",
            },
            get_delivery: { deliveryId },
            get_timeline: { requestId: r.request.id },
            preview_replay: { deliveryIds: [deliveryId] },
          }[tool.name] ?? {},
        );
        expect(JSON.stringify(result)).not.toContain("private-");
      }
      const list = yield* kit.read("search_deliveries", {
        status: "failed",
        destination: "app",
      });
      expect(list).toMatchObject({
        items: [{ deliveryId, responseStatus: 502 }],
      });
      expect(yield* kit.read("list_issues", {})).toMatchObject({
        items: [{ deliveryId, kind: "502" }],
      });
      yield* kit
        .read("search_requests", { fields: ["secret"] })
        .pipe(Effect.flip);
      yield* kit
        .read("search_requests", { search: "private-body" })
        .pipe(Effect.flip);
    }),
);

it.effect(
  "subscriber and publish grants are separate, preview is inert and stale routing is refused",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const subscribers = tools(h, ["subscriptions:write"]);
      const publishers = tools(h, ["events:publish"]);
      const sub = {
        recipient: "team",
        endpoint: "alerts",
        events: ["invoice.paid"],
        url: urlOf("customer"),
        confirmed: true,
      };
      const event = {
        recipient: "team",
        id: "evt_1",
        type: "invoice.paid",
        data: { total: 10 },
        confirmed: true,
      };
      for (const url of [
        "http://localhost:3000/",
        "https://127.0.0.1/hook",
        "https://example.com/?token=abc",
        "https://actions.invalid/github/team/all",
      ])
        yield* subscribers
          .preview("subscribe_endpoint", { ...sub, url })
          .pipe(Effect.flip);
      yield* subscribers.preview("publish_event", event).pipe(Effect.flip);
      yield* publishers.preview("subscribe_endpoint", sub).pipe(Effect.flip);
      yield* subscribers
        .preview("subscribe_endpoint", { ...sub, confirmed: false })
        .pipe(Effect.flip);
      const old = yield* publishers.preview("publish_event", event);
      const subscription = yield* subscribers.preview(
        "subscribe_endpoint",
        sub,
      );
      expect(subscription.version).toBe(0);
      expect((yield* h.client.getRouting()).version).toBe(0);
      yield* subscribers.execute(
        "subscribe_endpoint",
        sub,
        subscription.version,
      );
      yield* publishers
        .execute("publish_event", event, old.version)
        .pipe(Effect.flip);
      expect((yield* h.client.listRequests({ limit: 5 })).items).toEqual([]);
      const preview = yield* publishers.preview("publish_event", event);
      expect(preview.summary).toContain("team.alerts");
      expect(
        yield* publishers.execute("publish_event", event, preview.version),
      ).toMatchObject({ duplicate: false, deliveries: [expect.any(String)] });
      expect(
        yield* publishers.execute("publish_event", event, preview.version),
      ).toMatchObject({ duplicate: true });
    }),
);

it.effect(
  "samples use provider fixtures, custom bodies require separate access, and protected sources cannot sign tests",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(
        routing({
          sources: { stripe: { verify: "stripe" } },
          destinations: { app: { url: urlOf("app") } },
          connections: [{ source: "stripe", destination: "app" }],
        }),
      );
      yield* h.client.setSourceSecret({
        source: "stripe",
        secret: SigningSecret.make("whsec_sample_key_here"),
        keepPreviousSeconds: 0,
        setBy: "owner",
      });
      const sample = {
        source: "stripe",
        event: "invoice.paid",
        confirmed: true,
      };
      const custom = { source: "stripe", body: "{}", confirmed: true };
      const kit = tools(h, ["tests:send"]);
      const protectedKit = tools(h, all, "stripe");
      yield* protectedKit.preview("test_connection", sample).pipe(Effect.flip);
      yield* protectedKit.preview("test_custom", custom).pipe(Effect.flip);
      yield* kit
        .preview("test_connection", { ...sample, body: "{}" })
        .pipe(Effect.flip);
      yield* kit.preview("test_custom", custom).pipe(Effect.flip);
      const preview = yield* kit.preview("test_connection", sample);
      expect((yield* h.client.listRequests({ limit: 5 })).items).toEqual([]);
      const result = yield* kit.execute(
        "test_connection",
        sample,
        preview.version,
      );
      expect(result).toMatchObject({ held: false });
      expect((yield* h.client.listRequests({ limit: 5 })).items).toMatchObject([
        {
          test: true,
          eventType: "invoice.paid",
          verification: { status: "verified" },
        },
      ]);
    }),
);

it.effect(
  "bulk replay freezes distinct concrete IDs and cannot substitute for a single replay",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(urlOf("app"), Destinations.ok);
      const ids: DeliveryId[] = [];
      for (const _ of [1, 2, 3]) {
        const [id] = (yield* h.receive("/stripe")).deliveries;
        ids.push(id!);
        yield* h.settled(id!);
      }
      const kit = tools(h, ["deliveries:replay-bulk"]);
      for (const deliveryIds of [
        [ids[0]],
        [ids[0], ids[0]],
        Array.from({ length: 21 }, () => ids[0]),
      ]) {
        yield* kit
          .preview("replay_deliveries", { deliveryIds, confirmed: true })
          .pipe(Effect.flip);
      }
      yield* kit
        .preview("replay_delivery", { deliveryId: ids[0], confirmed: true })
        .pipe(Effect.flip);
      const selected = { deliveryIds: ids.slice(0, 2), confirmed: true };
      const review = yield* kit.preview("replay_deliveries", selected);
      expect(review.summary).toContain(ids[0]!);
      expect(review.summary).not.toContain(ids[2]!);
      yield* kit.execute("replay_deliveries", selected, review.version);
      expect(
        (yield* h.client.listDeliveries({ limit: 5, status: "pending" })).items
          .map((d) => d.id)
          .sort(),
      ).toEqual(ids.slice(0, 2).sort());
    }),
);

it.effect(
  "new connections enforce the chosen verification and provider setup only hands off on approval",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const kit = make(
        h.client,
        h.environmentId,
        "member",
        true,
        undefined,
        () =>
          Effect.succeed({
            url: "https://example.com/approval",
            expiresInSeconds: 600,
          }),
        ["connections:write"],
      );
      const target = {
        source: "stripe",
        destination: "app",
        url: urlOf("app"),
        confirmed: true,
      };
      yield* kit.preview("connect_custom", target).pipe(Effect.flip);
      const connect = { ...target, verify: "stripe" };
      yield* kit
        .preview("connect_custom", { ...connect, url: "https://127.0.0.1/bad" })
        .pipe(Effect.flip);
      const previewKit = tools(h, ["webhooks:read"]);
      expect(
        yield* previewKit.read("preview_connection", {
          source: target.source,
          destination: target.destination,
          url: target.url,
          verify: "stripe",
        }),
      ).toEqual({
        source: "stripe",
        destination: "app",
        verify: "stripe",
        addsDestination: true,
        addsConnection: true,
      });
      const review = yield* kit.preview("connect_custom", connect);
      expect(review.summary).toContain("Require stripe verification");
      yield* kit.execute("connect_custom", connect, review.version);
      const received = yield* h.receive("/stripe");
      expect(received.held).toBeTrue();
      const setup = {
        source: "github",
        destination: "app",
        provider: "github",
        repository: "owner/test",
        confirmed: true,
      };
      yield* kit
        .preview("authorize_provider", { ...setup, token: "secret" })
        .pipe(Effect.flip);
      const manual = yield* kit.preview("connect_provider", {
        source: "polar",
        destination: "app",
        provider: "polar",
        confirmed: true,
      });
      expect(manual.summary).toContain("Require polar verification");
      const provider = yield* kit.preview("authorize_provider", setup);
      expect(provider.summary).toContain("owner/test");
      expect(provider.summary).not.toContain("https://example.com/approval");
      expect(
        yield* kit.execute("authorize_provider", setup, provider.version),
      ).toMatchObject({ url: "https://example.com/approval" });
      expect((yield* h.client.getRouting()).version).toBe(1);
    }),
);

it.effect(
  "a routing change after the API's last read still refuses every reviewed object operation",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      const old = yield* h.client.applyRouting(
        routingTo({ app: urlOf("app") }),
      );
      const [id] = (yield* h.receive("/stripe")).deliveries;
      h.destinations.answer(urlOf("app"), Destinations.ok);
      yield* h.settled(id!);
      yield* h.client.applyRouting(routingTo({ app: urlOf("new") }));
      // Simulate the API retaining the approved snapshot while another caller
      // changes routes before the write arrives at the environment object.
      const kit = make(
        { ...h.client, getRouting: () => Effect.succeed(old) },
        h.environmentId,
        "member",
        true,
        undefined,
        undefined,
        all,
      );
      const allWrites = [
        [
          "publish_event",
          { recipient: "team", id: "first", type: "event", data: null },
        ],
        [
          "subscribe_endpoint",
          {
            recipient: "team",
            endpoint: "alerts",
            events: ["event"],
            url: urlOf("customer"),
          },
        ],
        [
          "connect_custom",
          { source: "github", destination: "app", verify: "github" },
        ],
        ["test_custom", { source: "stripe", body: "{}" }],
        ["replay_delivery", { deliveryId: id }],
      ] as const;
      for (const [tool, args] of allWrites) {
        const result = yield* kit
          .execute(tool, { ...args, confirmed: true }, old.version)
          .pipe(Effect.flip);
        expect(result).toMatchObject({ _tag: "RoutingAhead", version: 2 });
      }
      expect((yield* h.client.listRequests({ limit: 5 })).items).toHaveLength(
        1,
      );
      expect((yield* h.client.getRouting()).version).toBe(2);
      expect((yield* h.client.getDelivery(id!)).delivery.status).toBe(
        "delivered",
      );
    }),
);
