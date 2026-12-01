/**
 * What a passkey is bound to, by the one rule: a domain the stack was
 * deployed with, `localhost`, or nothing at all, and the plugin loaded
 * only where it is something.
 */
import { describe, expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, Option } from "effect";
import * as AdminOrigin from "../src/AdminOrigin.ts";
import * as Passkeys from "../src/Passkeys.ts";
import * as RelyingParty from "../src/RelyingParty.ts";
import * as WebOrigin from "../src/WebOrigin.ts";

const { decide } = RelyingParty;
const some = Option.some;
const none = Option.none<string>();

describe("RelyingParty.decide", () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly domain: Option.Option<string>;
    readonly web: Option.Option<string>;
    readonly admin: Option.Option<string>;
    readonly expected: RelyingParty.RelyingParty;
  }> = [
    {
      name: "a domain: bound to it, from the site and `admin.`",
      domain: some("durablehooks.com"),
      web: some("https://durablehooks.com"),
      admin: some("https://admin.durablehooks.com"),
      expected: {
        _tag: "On",
        id: "durablehooks.com",
        origins: ["https://durablehooks.com", "https://admin.durablehooks.com"],
      },
    },
    {
      name: "a domain written loosely is the same domain",
      domain: some(" Durablehooks.com. "),
      web: some("https://durablehooks.com"),
      admin: some("https://admin.durablehooks.com"),
      expected: {
        _tag: "On",
        id: "durablehooks.com",
        origins: ["https://durablehooks.com", "https://admin.durablehooks.com"],
      },
    },
    {
      name: "localhost: bound to it, whatever the ports",
      domain: none,
      web: some("http://localhost:4402"),
      admin: some("http://localhost:4403"),
      expected: {
        _tag: "On",
        id: "localhost",
        origins: ["http://localhost:4402", "http://localhost:4403"],
      },
    },
    {
      name: "127.0.0.1: an address no passkey can be bound to",
      domain: none,
      web: some("http://127.0.0.1:4402"),
      admin: some("http://127.0.0.1:4403"),
      expected: { _tag: "Off" },
    },
    {
      name: "workers.dev: none, so nothing is made that a domain would void",
      domain: none,
      web: some("https://www.durablehooks.workers.dev"),
      admin: some("https://admin.durablehooks.workers.dev"),
      expected: { _tag: "Off" },
    },
    {
      name: "a domain the Workers are not served at: none",
      domain: some("durablehooks.com"),
      web: some("https://www.durablehooks.workers.dev"),
      admin: some("https://admin.durablehooks.workers.dev"),
      expected: { _tag: "Off" },
    },
    {
      name: "a domain served over plain http: none",
      domain: some("durablehooks.com"),
      web: some("http://durablehooks.com"),
      admin: some("http://admin.durablehooks.com"),
      expected: { _tag: "Off" },
    },
    {
      name: "one origin on localhost and one elsewhere: none",
      domain: none,
      web: some("http://localhost:4402"),
      admin: some("https://admin.durablehooks.workers.dev"),
      expected: { _tag: "Off" },
    },
    {
      name: "a domain that only ends like the host's: none",
      domain: some("hooks.com"),
      web: some("https://durablehooks.com"),
      admin: some("https://admin.durablehooks.com"),
      expected: { _tag: "Off" },
    },
    {
      name: "while the stack is planned: neither origin is known",
      domain: some("durablehooks.com"),
      web: none,
      admin: none,
      expected: { _tag: "Planning" },
    },
    {
      name: "with one origin unknown, still planning",
      domain: none,
      web: some("http://localhost:4402"),
      admin: none,
      expected: { _tag: "Planning" },
    },
  ];

  for (const { name, expected, ...input } of cases) {
    it.effect(name, () =>
      Effect.sync(() => {
        expect(decide(input)).toEqual(expected);
      }),
    );
  }
});

/** The rule and its plugins, for a Worker given `env` and a domain. */
const loaded = (env: Record<string, unknown>, domain?: string) =>
  RelyingParty.relyingParty.pipe(
    Effect.map((party) => ({
      party,
      plugins: Passkeys.plugins(party, { mail: false }),
    })),
    Effect.provideService(Cloudflare.Workers.WorkerEnvironment, env),
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown(
          domain === undefined ? {} : { DURABLEHOOKS_DOMAIN: domain },
        ),
      ),
    ),
  );

describe("Passkeys.plugins", () => {
  it.effect("a stack on workers.dev addresses loads no plugin", () =>
    Effect.gen(function* () {
      const { party, plugins } = yield* loaded({
        [WebOrigin.bindingName]: "https://www.durablehooks.workers.dev",
        [AdminOrigin.bindingName]: "https://admin.durablehooks.workers.dev/",
      });

      expect(party).toEqual({ _tag: "Off" });
      expect(RelyingParty.offered(party)).toBe(false);
      expect(plugins).toEqual([]);
    }),
  );

  it.effect(
    "a stack with a domain loads it, bound to the domain and its two origins",
    () =>
      Effect.gen(function* () {
        const { party, plugins } = yield* loaded(
          {
            [WebOrigin.bindingName]: "https://durablehooks.com/",
            [AdminOrigin.bindingName]: "https://admin.durablehooks.com",
          },
          "durablehooks.com",
        );
        const [plugin] = plugins;

        expect(RelyingParty.offered(party)).toBe(true);
        expect(plugins).toHaveLength(1);
        expect(plugin?.id).toBe("passkey");
        expect(plugin?.options).toMatchObject({
          rpID: "durablehooks.com",
          rpName: "Durablehooks",
          origin: [
            "https://durablehooks.com",
            "https://admin.durablehooks.com",
          ],
          authenticatorSelection: {
            residentKey: "required",
            userVerification: "required",
          },
        });
      }),
  );

  it.effect(
    "while the stack is planned it is loaded for its table, and offers nothing",
    () =>
      Effect.gen(function* () {
        const { party, plugins } = yield* loaded({}, "durablehooks.com");

        expect(party).toEqual({ _tag: "Planning" });
        expect(RelyingParty.offered(party)).toBe(false);
        expect(plugins.map((plugin) => plugin.id)).toEqual(["passkey"]);
      }),
  );

  it.effect("each path a passkey is used by is limited, but listing", () =>
    Effect.sync(() => {
      const limits = Passkeys.limits((max) => max);

      expect(limits).toEqual({
        [Passkeys.paths.challenge]: 10,
        [Passkeys.paths.signIn]: 5,
        [Passkeys.paths.registerOptions]: 5,
        [Passkeys.paths.register]: 5,
        [Passkeys.paths.rename]: 10,
        [Passkeys.paths.remove]: 10,
      });
      expect(Object.keys(limits)).not.toContain(Passkeys.paths.list);
    }),
  );
});
