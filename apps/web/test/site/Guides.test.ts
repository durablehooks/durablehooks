/**
 * The guides' code runs, and verifies what its provider signs.
 *
 * A guide (`content/docs/guides/`) is for someone who does not use
 * Durablehooks yet, and its code is copied into their app, so every block
 * that verifies a signature is run here against the provider's preset: its
 * `example`, the provider's signed request. Each such block is written out
 * under its title, beside this app's dependencies (so `stripe` resolves as
 * it would in the reader's app), imported, and must accept the example as
 * it arrived, and refuse it with its body written out again as a parser
 * would, with another secret, with text after its signature, and once
 * its time is past the tolerance;
 * where the provider carries a signature per secret while one is rolled,
 * it must accept a header whose first signature is another secret's.
 *
 * Every JavaScript or TypeScript block in a guide has a title and is either
 * run or named as wiring around one that is (an Express or Next.js route,
 * which needs its framework to run): a new block cannot be published
 * untested by mistake. A guide for another provider is a line in `guides`.
 */
import { afterAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { titleOf } from "@durablehooks/docs-kit/Code";
import { islands } from "@durablehooks/docs-kit/Islands";
import { Frontmatter } from "@durablehooks/docs-kit/Site";
import * as Walk from "@durablehooks/docs-kit/Walk";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import type { Headers } from "@durablehooks/signatures/domain/SignedRequest";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import { MarkdownParser } from "@effect/ui/html";
import { DateTime, Effect, Option, Result } from "effect";

/** What a block is given: a request as it arrived, and the secret to check it with. */
interface Arrived {
  readonly headers: Headers;
  readonly body: string;
  readonly secret: string;
}

/**
 * How a block that verifies is called: from its module and a request to
 * whether it accepted it, or a promise of it. A block that throws, or
 * rejects, refused it.
 */
type Verifies = (module: Record<string, unknown>, arrived: Arrived) => unknown;

interface Guide {
  /** The page's source, under `content/docs`. */
  readonly page: string;
  readonly preset: Presets.PresetName;
  /** Text a person pastes into a search, which the page must say. */
  readonly says: ReadonlyArray<string>;
  /** What a block's module reads from the environment when it loads. */
  readonly env: Readonly<Record<string, string>>;
  /** The blocks that verify, by title, and how each is called. */
  readonly run: Readonly<Record<string, Verifies>>;
  /** The blocks around one that is run, by title, and what each must say. */
  readonly wiring: Readonly<Record<string, ReadonlyArray<string>>>;
}

/** A function a block's module exports. */
const exported = (
  module: Record<string, unknown>,
  name: string,
): ((...args: ReadonlyArray<unknown>) => unknown) => {
  const value = module[name];
  if (typeof value !== "function") {
    throw new Error(`the block exports no function ${name}`);
  }
  return value as (...args: ReadonlyArray<unknown>) => unknown;
};

/** Calls `fn` with `name` set to `value` in the environment, as an app would read it. */
const withEnv = async (
  name: string,
  value: string,
  fn: () => unknown,
): Promise<unknown> => {
  const before = process.env[name];
  process.env[name] = value;
  try {
    return await fn();
  } finally {
    if (before === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = before;
    }
  }
};

/**
 * The headers with `zz` after every hex signature (`v1=<hex>zz`), or
 * `undefined` where there is none: a parser that stops at the first
 * character that is not hex, as Node's `Buffer.from` does, would read the
 * signature alone and accept it.
 */
const trailing = (headers: Headers): Headers | undefined => {
  let changed = false;
  const padded = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      value.replace(/=([0-9a-f]{64})(?=,|$)/gi, (_, hex: string) => {
        changed = true;
        return `=${hex}zz`;
      }),
    ]),
  );
  return changed ? padded : undefined;
};

const guides: ReadonlyArray<Guide> = [
  {
    page: "guides/cloudflare-workers",
    preset: "shopify",
    says: ["X-Shopify-Hmac-Sha256", "crypto.subtle.verify"],
    env: {},
    wiring: {},
    run: {
      "worker.js": async (module, { headers, body, secret }) => {
        const worker = module.default as {
          fetch: (
            request: Request,
            env: { SHOPIFY_SECRET: string },
          ) => Promise<Response>;
        };
        const response = await worker.fetch(
          new Request("https://worker.test/shopify", {
            method: "POST",
            headers,
            body,
          }),
          { SHOPIFY_SECRET: secret },
        );
        return response.status === 204;
      },
    },
  },
  {
    page: "guides/github",
    preset: "github",
    says: ["X-Hub-Signature-256", "timingSafeEqual"],
    env: {},
    wiring: {},
    run: {
      "verify-github.js": (module, { headers, body, secret }) =>
        exported(module, "verify")(
          Buffer.from(body),
          headers["x-hub-signature-256"],
          secret,
        ),
    },
  },
  {
    page: "guides/shopify",
    preset: "shopify",
    says: ["X-Shopify-Hmac-Sha256", "timingSafeEqual"],
    env: {},
    wiring: {},
    run: {
      "verify-shopify.js": (module, { headers, body, secret }) =>
        exported(module, "verify")(
          Buffer.from(body),
          headers["x-shopify-hmac-sha256"],
          secret,
        ),
    },
  },
  {
    page: "guides/stripe",
    preset: "stripe",
    says: [
      "No signatures found matching the expected signature for payload",
      "Stripe-Signature",
      "whsec_",
      "express.raw({ type:",
      "await req.text()",
      "constructEvent",
      "Timestamp outside the tolerance zone",
    ],
    env: { STRIPE_SECRET_KEY: "sk_test_for_examples_only" },
    run: {
      "lib/stripe-webhook.js": async (module, { headers, body, secret }) => {
        await withEnv("STRIPE_WEBHOOK_SECRET", secret, () =>
          exported(module, "stripeEvent")(body, headers["stripe-signature"]),
        );
        return true;
      },
      "verify-stripe-signature.js": (module, { headers, body, secret }) =>
        exported(module, "verifyStripeSignature")(
          Buffer.from(body),
          headers["stripe-signature"],
          secret,
        ),
      "verify-stripe-signature.web.js": (module, { headers, body, secret }) =>
        exported(module, "verifyStripeSignature")(
          body,
          headers["stripe-signature"],
          secret,
        ),
    },
    wiring: {
      "server.js": [
        'express.raw({ type: "application/json" })',
        "stripeEvent(",
      ],
      "app/api/webhooks/stripe/route.ts": ["await req.text()", "stripeEvent("],
    },
  },
];

/** A fenced block of a page: its language, its title and its code. */
interface Block {
  readonly language: string;
  readonly title: string | undefined;
  readonly code: string;
}

const scripts = new Set(["js", "javascript", "ts", "typescript"]);

/**
 * Every code block of a page, read by the docs kit's own parser, so a
 * block written any way the site draws one (a ``` or a ~~~ fence, inside
 * a callout or a list) is here.
 */
const blocksOf = (markdown: string): ReadonlyArray<Block> =>
  Walk.codeBlocks(
    MarkdownParser.parseMarkdownWithFrontmatter(markdown, {
      islands,
      frontmatter: Frontmatter,
    }).document,
  ).map((block) => ({
    language: Option.getOrElse(block.language, () => ""),
    title: titleOf(Option.getOrUndefined(block.meta)) ?? undefined,
    code: block.value,
  }));

test("a block is read however the site lets it be fenced", () => {
  const page = [
    "---",
    "title: Fences",
    "---",
    "",
    "~~~js [tilde.js]",
    "export const a = 1;",
    "~~~",
    "",
    ':::Callout{tone="note"}',
    "```ts [inside.ts]",
    "export const b = 2;",
    "```",
    ":::",
  ].join("\n");
  expect(blocksOf(page)).toEqual([
    { language: "js", title: "tilde.js", code: "export const a = 1;" },
    { language: "ts", title: "inside.ts", code: "export const b = 2;" },
  ]);
});

const pageOf = (page: string) =>
  Bun.file(new URL(`../../content/docs/${page}.md`, import.meta.url)).text();

/**
 * Where the blocks are written: under this app's `node_modules`, which is
 * ignored, so a bare import resolves to this app's dependency as it would
 * to the reader's.
 */
const cache = join(import.meta.dir, "../../node_modules/.cache");
await mkdir(cache, { recursive: true });
const written = await mkdtemp(join(cache, "guides-"));

afterAll(async () => {
  setSystemTime();
  await rm(written, { recursive: true, force: true });
});

/** Whether a block accepted a request, read at `at`. */
const accepts = async (
  verifies: Verifies,
  module: Record<string, unknown>,
  arrived: Arrived,
  at: DateTime.Utc,
): Promise<boolean> => {
  setSystemTime(new Date(DateTime.toEpochMillis(at)));
  try {
    return Boolean(await verifies(module, arrived));
  } catch {
    return false;
  } finally {
    setSystemTime();
  }
};

/** The body as a JSON parser writes it out again: what a framework hands over. */
const rewritten = (body: string): string => {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return `${body}\n`;
  }
};

/** Another secret of the same form: the same but its last four characters. */
const another = (secret: string): string =>
  `${secret.slice(0, -4)}${secret.endsWith("AAAA") ? "BBBB" : "AAAA"}`;

/**
 * The example signed with another secret and its own, as the provider signs
 * while a secret is rolled, the other's signature first; absent where the
 * provider carries one signature.
 */
const rolled = (
  preset: Presets.PresetName,
  at: DateTime.Utc,
): Option.Option<Headers> => {
  const { example } = Presets.presetOf(preset);
  const scheme = Presets.resolve(preset);
  const keyOf = (secret: string, standing: "current" | "previous") =>
    Result.getOrThrow(scheme.key(SigningSecret.make(secret), standing));
  const keys = [
    keyOf(another(example.secret), "current"),
    keyOf(example.secret, "previous"),
  ] as const;
  if (scheme.signsWith(keys).length < 2) {
    return Option.none();
  }
  return Option.map(scheme.sign, (sign) => ({
    ...example.headers,
    ...Effect.runSync(
      sign(
        {
          headers: example.headers,
          body: new TextEncoder().encode(example.body),
        },
        keys,
        at,
      ).pipe(Effect.provide(CryptoAtOnce)),
    ),
  }));
};

for (const guide of guides) {
  const preset = Presets.presetOf(guide.preset);
  const { example } = preset;
  const arrived = DateTime.makeUnsafe(example.at);
  const tolerance = Presets.resolve(guide.preset).toleranceSeconds;
  const markdown = await pageOf(guide.page);
  const blocks = blocksOf(markdown);
  const titled = (title: string): Block => {
    const block = blocks.find((each) => each.title === title);
    if (block === undefined) {
      throw new Error(`${guide.page} has no block titled ${title}`);
    }
    return block;
  };

  describe(`the guide ${guide.page}`, () => {
    test("says what a person would search for", () => {
      for (const text of guide.says) {
        expect({ text, said: markdown.includes(text) }).toEqual({
          text,
          said: true,
        });
      }
    });

    test("runs or names every block of code, each by its title", () => {
      const named = new Set([
        ...Object.keys(guide.run),
        ...Object.keys(guide.wiring),
      ]);
      const code = blocks.filter((block) => scripts.has(block.language));
      // The config file shown for Durablehooks verifies nothing.
      const shown = code
        .map((block) => block.title)
        .filter((title) => title !== "durablehooks.config.ts");
      expect([...shown].sort()).toEqual([...named].sort());
    });

    for (const [title, needs] of Object.entries(guide.wiring)) {
      test(`${title} is wiring around the code that is run`, () => {
        for (const text of needs) {
          expect({ text, said: titled(title).code.includes(text) }).toEqual({
            text,
            said: true,
          });
        }
      });
    }

    for (const [title, verifies] of Object.entries(guide.run)) {
      describe(title, () => {
        const module = (async () => {
          const file = join(written, guide.page, title);
          await mkdir(dirname(file), { recursive: true });
          await Bun.write(file, titled(title).code);
          const before = Object.keys(guide.env).map(
            (name) => [name, process.env[name]] as const,
          );
          Object.assign(process.env, guide.env);
          try {
            return (await import(pathToFileURL(file).href)) as Record<
              string,
              unknown
            >;
          } finally {
            for (const [name, value] of before) {
              if (value === undefined) {
                delete process.env[name];
              } else {
                process.env[name] = value;
              }
            }
          }
        })();
        const request: Arrived = {
          headers: example.headers,
          body: example.body,
          secret: example.secret,
        };

        test(`accepts ${preset.title}'s signed request`, async () => {
          expect(await accepts(verifies, await module, request, arrived)).toBe(
            true,
          );
        });

        test("refuses its body written out again", async () => {
          const body = rewritten(example.body);
          expect(body).not.toBe(example.body);
          expect(
            await accepts(
              verifies,
              await module,
              { ...request, body },
              arrived,
            ),
          ).toBe(false);
        });

        test("refuses another secret", async () => {
          expect(
            await accepts(
              verifies,
              await module,
              { ...request, secret: another(example.secret) },
              arrived,
            ),
          ).toBe(false);
        });

        const padded = trailing(example.headers);
        if (padded !== undefined) {
          test("refuses a signature with text after it", async () => {
            expect(
              await accepts(
                verifies,
                await module,
                { ...request, headers: padded },
                arrived,
              ),
            ).toBe(false);
          });
        }

        if (tolerance !== undefined) {
          test("refuses it once it was signed too long ago", async () => {
            const late = DateTime.add(arrived, { seconds: tolerance + 60 });
            expect(await accepts(verifies, await module, request, late)).toBe(
              false,
            );
          });
        }

        const whileRolled = rolled(guide.preset, arrived);
        if (Option.isSome(whileRolled)) {
          test("accepts a signature for each secret while one is rolled", async () => {
            const headers = whileRolled.value;
            expect(headers).not.toEqual(example.headers);
            expect(
              await accepts(
                verifies,
                await module,
                { ...request, headers },
                arrived,
              ),
            ).toBe(true);
          });
        }
      });
    }
  });
}
