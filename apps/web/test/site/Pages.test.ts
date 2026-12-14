/**
 * The public site's pages: what each shows, and that what is sent to a
 * browser is a whole document with nothing in it that runs.
 *
 * A page is looked at twice. As a scene, to ask what a person and a screen
 * reader find on it; and as the document the server renders, to check the
 * markup itself.
 */
import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect } from "effect";
import {
  beatSeconds,
  brands,
  feed,
  homeHead,
  initialAges,
  nav,
  plans,
  providers,
} from "../../src/site/Content.ts";
import * as Links from "../../src/site/Links.ts";
import { HomePage } from "../../src/site/pages/HomePage.ts";
import { rows } from "../../src/site/pages/home/LiveFeed.ts";
import { NotFoundPage } from "../../src/site/pages/NotFoundPage.ts";
import { PricingPage } from "../../src/site/pages/PricingPage.ts";
import * as Render from "../../src/site/Render.ts";

const links = Links.defaults;
const pages = [
  ["the home page", HomePage],
  ["the pricing page", PricingPage],
  ["the page for an unknown address", NotFoundPage],
] as const;

const rendered = await Effect.runPromise(Render.render(links));
const home = rendered.pages.get("/") ?? "";
const start = rendered.pages.get("/start") ?? "";
const pricing = rendered.pages.get("/pricing") ?? "";
const documents: ReadonlyArray<readonly [string, string]> = [
  ...rendered.pages,
  ["an unknown address", rendered.notFound],
];

// The same site on a deployment whose sign-up is open to anyone.
const open = await Effect.runPromise(
  Render.render(links, undefined, undefined, { signUpOpen: true }),
);
const openDocuments: ReadonlyArray<readonly [string, string]> = [
  ...open.pages,
  ["an unknown address", open.notFound],
];

const styles = (name: string) =>
  Bun.file(new URL(`../../src/styles/${name}`, import.meta.url)).text();

describe("every page", () => {
  for (const [name, page] of pages) {
    it.effect(
      `${name} has the signed-out header, one main and the footer`,
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(page, { links });

          s.expect(HtmlLocator.role("banner")).toHaveCount(1);
          s.expect(HtmlLocator.role("main")).toHaveCount(1);
          s.expect(HtmlLocator.role("contentinfo")).toHaveCount(1);
          s.expect(HtmlLocator.role("heading", { level: 1 })).toHaveCount(1);
          s.expect(HtmlLocator.role("navigation", { name: "Site" })).toExist();
          s.expect(
            HtmlLocator.role("link", { name: "Skip to content" }),
          ).toHaveAttribute("href", "#main");
          s.expect(
            HtmlLocator.role("link", { name: "Durablehooks" }),
          ).toHaveAttribute("href", "/");
          const header = HtmlLocator.role("banner");
          // In the bar, and in the menu for a phone's width.
          s.expect(
            Locator.inside(
              header,
              HtmlLocator.role("link", { name: "Sign in" }),
            ),
          ).toHaveCount(2);
          s.expect(
            Locator.inside(
              HtmlLocator.role("navigation", { name: "Menu" }),
              HtmlLocator.role("link", { name: "Sign in" }),
            ),
          ).toHaveAttribute("href", "/app/sign-in");
          if (page === HomePage) {
            s.expect(
              Locator.inside(
                header,
                HtmlLocator.role("button", { name: "Get started" }),
              ),
            ).toHaveAttribute("popovertarget", "quickstart");
          } else {
            s.expect(
              Locator.inside(
                header,
                HtmlLocator.role("link", { name: "Get started" }),
              ),
            ).toHaveAttribute("href", "/start");
          }

          const site = HtmlLocator.role("navigation", { name: "Site" });
          const inSite = (label: string) =>
            Locator.inside(site, HtmlLocator.role("link", { name: label }));
          s.expect(inSite("Product")).toHaveAttribute("href", "/#product");
          s.expect(inSite("CLI")).toHaveAttribute("href", "/docs/cli");
          s.expect(inSite("Pricing")).toHaveAttribute("href", "/pricing");
          s.expect(inSite("GitHub")).toHaveAttribute("href", Links.repository);
          s.expect(
            Locator.inside(
              HtmlLocator.role("contentinfo"),
              HtmlLocator.role("link", { name: "Licences" }),
            ),
          ).toHaveAttribute(
            "href",
            `${Links.repository}/blob/main/LICENSING.md`,
          );
        }),
    );
  }

  for (const [name, page] of pages) {
    it.effect(
      `${name} has a menu in its header that holds every link of the bar`,
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(page, { links });
          const header = HtmlLocator.role("banner");
          const menu = Locator.inside(header, Locator.tag("details"));

          s.expect(menu).toHaveCount(1);
          s.expect(Locator.inside(menu, Locator.tag("summary"))).toHaveText(
            "Menu",
          );
          const inMenu = (label: string) =>
            Locator.inside(
              HtmlLocator.role("navigation", { name: "Menu" }),
              HtmlLocator.role("link", { name: label }),
            );
          for (const item of nav) {
            s.expect(inMenu(item.label)).toHaveAttribute(
              "href",
              links[item.link],
            );
          }
          s.expect(inMenu("Sign in")).toHaveAttribute("href", links.signIn);
        }),
    );
  }

  for (const [path, body] of documents) {
    test(`${path} keeps its header's menu closed and works with no script`, () => {
      const header = /<header[\s\S]*?<\/header>/.exec(body)?.[0] ?? "";
      const details = header.match(/<details[^>]*>/g) ?? [];

      // A native disclosure: the browser opens it, with nothing to run.
      expect(details).toHaveLength(1);
      expect(details[0]).not.toMatch(/\sopen[\s=>]/);
      expect(header).toContain("<summary");
      expect(header).toContain('<nav aria-label="Menu"');
    });

    test(`${path} is a whole document, in English, with a title and a description`, () => {
      expect(body.startsWith("<!doctype html>\n<html lang=")).toBe(true);
      expect(body).toContain('<html lang="en"');
      expect(body.trimEnd().endsWith("</html>")).toBe(true);
      expect(body).toContain('<meta charset="utf-8" />');
      expect(body).toContain('name="viewport"');
      expect(body).toMatch(/<title[^>]*>[^<]*Durablehooks[^<]*<\/title>/);
      expect(body).toMatch(/<meta name="description" content="[^"]+"/);
      expect(body.match(/<main[ >]/g)).toHaveLength(1);
      expect(body.match(/<h1[ >]/g)).toHaveLength(1);
    });

    test(`${path} has no inline script, style or handler`, () => {
      const scripts = body.match(/<script[^>]*>[^<]*<\/script>/g) ?? [];
      expect(scripts).toEqual(
        /^\/(docs|blog|compare)(?:\/|$)/.test(path)
          ? ['<script defer src="/assets/docs.js"></script>']
          : path.startsWith("/tools/")
            ? ['<script type="module" src="/assets/tools.js"></script>']
            : path === "/" || path === "/start" || path === "/tools"
              ? ['<script defer src="/assets/quickstart.js"></script>']
              : [],
      );
      expect(body.match(/<script/g) ?? []).toHaveLength(scripts.length);
      expect(body).not.toContain("<style");
      expect(body).not.toContain("style=");
      expect(body).not.toMatch(/\son[a-z]+=/);
      expect(body).not.toContain("javascript:");
    });

    test(`${path} loads the stylesheet and Geist, and nothing else`, () => {
      const head = /<head>(.*?)<\/head>/s.exec(body)?.[1] ?? "";
      const loaded = Array.from(
        head.matchAll(/<link rel="(?:stylesheet|preconnect)" href="([^"]+)"/g),
        (match) => match[1],
      );

      expect(loaded).toHaveLength(4);
      expect(loaded.slice(0, 2)).toEqual([
        "https://fonts.googleapis.com",
        "https://fonts.gstatic.com",
      ]);
      expect(loaded[2]).toMatch(/^https:\/\/fonts\.googleapis\.com\/css2\?/);
      expect(loaded[3]).toBe("/assets/main.css");
      expect(head).toContain('<link rel="icon" href="/assets/orbit.svg"');
      expect(body).not.toMatch(/<(?:img|iframe|object|embed|video|audio)[ >]/);
    });

    test(`${path} links only to known destinations`, () => {
      const main = body.slice(body.indexOf("<body"));
      const references = Array.from(
        main.matchAll(/href="([^"]*)"/g),
        (match) => match[1] ?? "",
      );

      expect(references.length).toBeGreaterThan(5);
      for (const reference of references) {
        const allowed =
          reference.startsWith("#") ||
          reference.startsWith("/") ||
          (path === "/status" &&
            reference ===
              "mailto:hello@durablehooks.com?subject=Service%20incident") ||
          ([
            "/terms",
            "/privacy",
            "/status",
            "/security",
            "/reliability",
            "/support",
            "/changelog",
          ].includes(path) &&
            reference === "mailto:hello@durablehooks.com") ||
          reference.startsWith(Links.repository) ||
          (path === "/docs/guides/stripe" &&
            reference === "https://docs.stripe.com/webhooks") ||
          (path === "/docs/guides/stripe-subscriptions" &&
            (reference === "https://docs.stripe.com/billing/testing" ||
              reference === "https://docs.stripe.com/testing")) ||
          (path === "/docs/guides/shopify-replay" &&
            (reference ===
              "https://shopify.dev/docs/apps/build/webhooks/troubleshoot" ||
              reference === "https://shopify.dev/docs/apps/build/webhooks")) ||
          (path === "/docs/guides/cloudflare-workers" &&
            (reference ===
              "https://developers.cloudflare.com/workers/runtime-apis/handlers/fetch/" ||
              reference ===
                "https://developers.cloudflare.com/workers/configuration/secrets/")) ||
          (path === "/docs/guides/ci" &&
            reference ===
              "https://docs.github.com/en/actions/tutorials/build-and-test-code/nodejs") ||
          (path === "/docs/guides/clerk" &&
            reference ===
              "https://clerk.com/docs/reference/backend/verify-webhook") ||
          (path === "/docs/guides/resend" &&
            reference ===
              "https://resend.com/changelog/managing-webhooks-via-api") ||
          (path.startsWith("/compare/") &&
            /^https:\/\/(hookdeck\.com|(?:www|docs)\.svix\.com|ngrok\.com|docs\.webhook\.site|smee\.io|docs\.stripe\.com|www\.getconvoy\.io)\//.test(
              reference,
            ));
        expect({ reference, allowed }).toEqual({ reference, allowed: true });
      }
      expect(references).not.toContain("#");
    });

    test(`${path} draws every logo from a symbol the same document has`, () => {
      const symbols = new Set(
        Array.from(body.matchAll(/<symbol id="([^"]+)"/g), (match) => match[1]),
      );
      const uses = Array.from(
        body.matchAll(/<use [^>]*href="([^"]*)"/g),
        (match) => match[1] ?? "",
      );

      for (const use of uses) {
        expect(use.startsWith("#")).toBe(true);
        expect({ use, drawn: symbols.has(use.slice(1)) }).toEqual({
          use,
          drawn: true,
        });
      }
    });

    test(`${path} only exposes controls that work without scripts`, () => {
      const inboxForm = path === "/start" || path === "/" || path === "/tools";
      if (inboxForm)
        expect(body).toMatch(/<form[^>]*action="\/inbox"[^>]*method="post"/);
      else expect(body).not.toContain("<form");
      const visible = path.startsWith("/tools")
        ? body.replace(/<section[^>]*\shidden[^>]*>[\s\S]*?<\/section>/g, "")
        : body;
      expect(visible).not.toContain("<select");
      // The docs' controls are hidden until their script shows them, and
      // the search field is in a dialog that is closed.
      for (const button of visible.match(/<button[^>]*>/g) ?? []) {
        if (inboxForm && button.includes('type="submit"')) continue;
        if (path === "/" && button.includes("popovertarget=")) {
          const target = /popovertarget="([^"]+)"/.exec(button)?.[1];
          expect(body).toContain(`id="${target}" popover="auto"`);
          continue;
        }
        expect(button).toMatch(/\shidden[\s=>]/);
      }
      const outsideDialogs = visible.replace(/<dialog[\s\S]*?<\/dialog>/g, "");
      for (const input of outsideDialogs.match(/<input[^>]*>/g) ?? []) {
        expect(path).toBe("/");
        expect(input).toContain('type="radio"');
        expect(input).toMatch(
          /name="(forward|monitor|workflow|signature-language)"/,
        );
      }
      expect(body.match(/<dialog[^>]*\sopen/g) ?? []).toHaveLength(0);
    });
  }
});

describe("sign-up", () => {
  /** The header of a rendered document, where the way in is. */
  const headerOf = (body: string) =>
    /<header[\s\S]*?<\/header>/.exec(body)?.[0] ?? "";

  /**
   * The text of a rendered document, each text node joined by `separator`.
   * Bun's HTML parser reads it, so a `>` in an attribute or a comment is
   * not taken for text, as stripping tags with a pattern would.
   */
  const textOf = (html: string, separator: string) => {
    const nodes: Array<string> = [];
    let node = "";
    new HTMLRewriter()
      .onDocument({
        text(chunk) {
          node += chunk.text;
          if (chunk.lastInTextNode) {
            nodes.push(node);
            node = "";
          }
        },
      })
      .transform(html);
    return nodes.join(separator);
  };

  for (const [name, page] of pages) {
    it.effect(
      `${name} offers Sign up in its header where anyone may sign up`,
      () =>
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(page, { links, signUpOpen: true });
          const header = HtmlLocator.role("banner");

          s.expect(
            Locator.inside(
              header,
              HtmlLocator.role("link", { name: "Sign up" }),
            ),
          ).toHaveAttribute("href", "/app/sign-up");
          s.expect(
            Locator.inside(
              header,
              HtmlLocator.role("link", { name: "Get started" }),
            ),
          ).toHaveCount(0);
          s.expect(
            Locator.inside(
              header,
              HtmlLocator.role("link", { name: "Sign in" }),
            ),
          ).toHaveCount(2);
        }),
    );
  }

  test("open, every document's header leads to making an account, the docs' included", () => {
    expect(openDocuments.length).toBe(documents.length);
    for (const [path, body] of openDocuments) {
      const header = headerOf(body);
      expect({ path, signUp: header.includes('href="/app/sign-up"') }).toEqual({
        path,
        signUp: true,
      });
    }
  });

  test("closed, no document's header offers to make an account", () => {
    for (const [path, body] of documents) {
      const header = headerOf(body);
      expect({ path, signUp: header.includes("/app/sign-up") }).toEqual({
        path,
        signUp: false,
      });
      expect(header.includes('href="/start"')).toBe(
        path !== "/start" && path !== "/",
      );
    }
  });

  test("open, the local demo still needs no account", () => {
    const body = open.pages.get("/") ?? "";
    const main = body.slice(body.indexOf("<main"));
    const text = textOf(main, "");

    expect(main.indexOf("Try it locally")).toBeGreaterThan(0);
    expect(main.indexOf("Try it locally")).toBeLessThan(
      main.indexOf("Set up with an agent"),
    );
    expect(text).toContain("npx durablehooks@latest demo");
    expect(text).toContain("No account required.");
    // The body is the same either way: only the header changes.
    expect(main).toBe(home.slice(home.indexOf("<main")));
  });

  test("no page says sign-up needs an invitation, nor that it is open", () => {
    for (const [path, body] of [...documents, ...openDocuments]) {
      const text = textOf(body, " ").toLowerCase();
      for (const claim of [
        "invited email",
        "requires an invitation",
        "private preview",
        "open to anyone",
        "anyone can sign up",
      ]) {
        expect({ path, claim, said: text.includes(claim) }).toEqual({
          path,
          claim,
          said: false,
        });
      }
    }
  });
});

describe("getting started", () => {
  test("both signup modes offer the same setup paths before authentication", () => {
    for (const pages of [rendered.pages, open.pages]) {
      const landing = pages.get("/")?.split("<main")[1] ?? "";
      expect(landing).toContain('href="/start"');
      expect(landing).toContain('popovertarget="quickstart"');
      expect(landing).toContain('id="quickstart" popover="auto"');
      expect(landing).toContain('action="/inbox"');
      expect(landing).toContain(
        'href="/docs/local-development#test-a-handler-without-an-account"',
      );
      const setup = pages.get("/start")?.split("<main")[1] ?? "";
      for (const page of [landing, setup]) {
        expect(page).toContain("Get a test URL");
        expect(page).toContain("See how to send");
        expect(page.match(/Copy prompt for agent/g)).toHaveLength(2);
        expect(page.match(/View prompt for agent/g)).toHaveLength(2);
        for (const direction of ["receive", "send"]) {
          expect(page).toContain('data-prompt="' + direction + '"');
        }
      }
      expect(setup).toContain("Receive webhooks");
      expect(setup).toContain('action="/inbox"');
      expect(setup).toContain("npx durablehooks init");
      expect(setup).toContain("Send webhooks");
      for (const href of [
        "/docs/local-development#test-a-handler-without-an-account",
        "/docs/local-development#with-a-coding-agent",
        "/docs/sending#add-a-subscriber",
        "/docs/sending#with-a-coding-agent",
        "/docs/cli#publish-a-customer-event",
        "/docs/sending#publish",
      ]) {
        expect(setup).toContain(`href="${href}"`);
        const [path, fragment] = href.split("#");
        if (path && fragment)
          expect(pages.get(path)).toContain(`id="${fragment}"`);
      }
    }
  });
});

describe("the home page", () => {
  test("leads with infrastructure and lets visitors choose a workflow", () => {
    const text = home.replace(/<[^>]+>/g, "");
    const landmarks = [
      "The reliable webhook platform for developers.",
      "Example dashboard",
      "One URL for any sender.",
      "One event, many destinations.",
      "Follow every attempt.",
      "Replay a failed delivery",
      "Bring real traffic to localhost.",
      "stripe.webhooks.constructEvent",
      "Managed or self-hosted",
      "Connect your first webhook",
    ];
    const diagram = home.indexOf(
      'aria-label="Webhook traffic flows from multiple senders through Durablehooks to different destinations."',
    );
    expect(diagram).toBeGreaterThan(home.indexOf("</h1>"));
    expect(diagram).toBeLessThan(home.indexOf("Example dashboard"));
    const positions = landmarks.map((label) => text.indexOf(label));

    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it.effect(
    "names each workflow and preserves deep links to both examples",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(HomePage, { links });

        for (const name of [
          "One URL for any sender.",
          "Replay a failed delivery",
          "Bring real traffic to localhost.",
          "Managed or self-hosted",
          "Connect your first webhook",
        ]) {
          s.expect(HtmlLocator.role("region", { name })).toExist();
        }
        s.expect(
          HtmlLocator.role("region", {
            name: "One URL for any sender.",
          }),
        ).toHaveAttribute("id", "receive");
        s.expect(
          HtmlLocator.role("region", {
            name: "Replay a failed delivery",
          }),
        ).toHaveAttribute("id", "deliver");
      }),
  );

  it.effect("starts and ends with the two ways in", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HomePage, { links });

      s.expect(
        HtmlLocator.role("button", { name: "Connect your app" }),
      ).toHaveAttribute("popovertarget", "quickstart");
      s.expect(
        HtmlLocator.role("link", { name: "Try it locally" }),
      ).toHaveAttribute("href", links.localDocs);
      s.expect(
        HtmlLocator.role("link", { name: "Set up with an agent" }),
      ).toHaveAttribute("href", "/docs/local-development#with-a-coding-agent");
      s.expect(
        HtmlLocator.role("link", { name: "View pricing" }),
      ).toHaveAttribute("href", "/pricing");
    }),
  );

  it.effect("shows every provider, and each feature of every band", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HomePage, { links });

      for (const key of providers) {
        s.expect(Locator.text(brands[key].name)).toExist();
      }
      s.expect(Locator.attr("data-slot", "feature")).toHaveCount(6);
      s.expect(HtmlLocator.role("heading", { level: 3 })).toHaveCount(8);
    }),
  );

  test("links to real workflows and explains both outcomes of each demo", () => {
    const text = home.replace(/<[^>]+>/g, " ");
    for (const label of [
      "Free local testing. No account required.",
      "npx durablehooks@latest demo",
      "dh dev stripe --to localhost:3000/billing",
      "dh trigger stripe invoice.paid",
      "dh replay latest",
      "open-source CLI",
      "same handler",
      "10,000 deliveries per month",
      "Polar or GitHub",
      "Automatic retries",
      "Cloud destinations retry automatically",
      "Signature mismatch",
      "View payload",
      "Stripe-Signature",
      "No deliveries",
      "Replay delivery",
      "Retry one endpoint without resending to the others.",
      "2 of 2 delivered",
      "dh mcp --dev",
      "get_delivery",
    ]) {
      expect(text).toContain(label);
    }
    for (const id of [
      "setup",
      "deliver",
      "receive",
      "forward",
      "monitor",
      "local",
    ]) {
      expect(home).toContain(`id="${id}"`);
    }
    for (const url of [
      "/docs/quickstart",
      "/docs/inspecting",
      "/docs/local-development",
      "/docs/verifying-signatures",
      "/docs/deliveries#replay",
    ]) {
      expect(home).toContain(`href="${url}"`);
      expect(rendered.pages.has(url.split("#")[0] ?? "")).toBe(true);
    }
    expect(text).not.toContain("npm install");
    const local = rendered.markdown.get("/docs/local-development.md")?.body;
    expect(local).toContain("npx durablehooks@latest demo");
    expect(local).toContain("npm install -g durablehooks");
    const cli = rendered.markdown.get("/docs/cli.md")?.body;
    expect(cli).toContain("npm install -g durablehooks");
    expect(cli).not.toContain("available from [source]");
    expect(local).toContain("dh trigger stripe invoice.paid --dev");
    expect(local).toContain("dh replay latest");
  });

  it.effect(
    "a visitor can inspect the request and replay the failed delivery on the page",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(HomePage, { links });
        s.expect(
          HtmlLocator.role("radio", { name: "Receive webhooks" }),
        ).toHaveAttribute("aria-controls", "receive");
        s.expect(HtmlLocator.role("radio", { name: "Replay" })).toHaveAttribute(
          "aria-controls",
          "deliver",
        );
        s.expect(Locator.attr("data-slot", "example-request")).toHaveCount(1);
        s.expect(Locator.attr("data-slot", "example-delivery")).toHaveCount(1);
      }),
  );

  test("switches workflows locally and keeps each direct target", () => {
    for (const key of [
      "receive",
      "send",
      "forward",
      "monitor",
      "deliver",
      "local",
    ]) {
      expect(home).not.toContain(`href="/#${key}"`);
      expect(home).toContain(`aria-controls="${key}"`);
      expect(home).toContain(`id="${key}"`);
    }
    expect(home).toContain("stripe.webhooks.constructEvent");
    expect(home).toContain("stripe.Webhook.construct_event");
    expect(home).toContain("Example dashboard");
    expect(home).toContain("dh listen");
  });

  it.effect(
    "names what its pictures are, for someone who cannot see them",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(HomePage, { links });

        s.expect(
          HtmlLocator.role("img", { name: "Requests arriving" }),
        ).toExist();
        for (const channel of ["Slack", "Email"]) {
          s.expect(HtmlLocator.role("img", { name: channel })).toExist();
        }
      }),
  );

  test("previews the signature header a delivery really carries", () => {
    const text = home.replace(/<[^>]+>/g, "");
    expect(text).toContain("webhook-signature");
    expect(text).toContain("v1,");
    expect(text).not.toContain("x-durablehooks-signature");
  });

  test("the live feed is a list that ends as it begins, so its turn is not seen", () => {
    const visible = initialAges.length;

    expect(rows).toHaveLength(feed.length + visible);
    expect(rows.slice(0, visible)).toEqual(rows.slice(-visible));
    // The newest is on top: read upwards, the list is the feed in order.
    expect([...rows].reverse().slice(0, feed.length)).toEqual([...feed]);
    expect(home.match(/data-slot="feed"/g)).toHaveLength(1);
  });

  test("the stylesheet moves the feed by the numbers the content gives", async () => {
    const css = await styles("main.css");
    const turn = feed.length * beatSeconds;

    expect(css).toContain(`--animate-feed: feed ${turn}s `);
    expect(css).toContain(`--animate-arrive: arrive ${beatSeconds}s `);
    // One row is 34 pixels (`h-8.5`), and a turn is one row for each request.
    expect(css).toContain(`transform: translateY(-${feed.length * 34}px);`);
    expect(home).toContain("animate-feed");
  });

  test("every brand's colour is a token the stylesheet declares", async () => {
    const tokens = await styles("tokens.css");
    const theme = await styles("main.css");
    const used = new Set(
      Array.from(
        home.matchAll(/text-logo-([a-z0-9]+)/g),
        (match) => match[1] ?? "",
      ),
    );

    expect(used.size).toBeGreaterThan(10);
    for (const brand of used) {
      expect(Object.keys(brands)).toContain(brand);
      expect(tokens).toContain(`--logo-${brand}: #`);
      expect(theme).toContain(`--color-logo-${brand}: var(--logo-${brand});`);
    }
  });

  // The owner's rule: the site claims only what the product does today,
  // since search engines and answer engines repeat a page as fact. These
  // were on the page once: no customer portal, no filters, no rate limits,
  // no destination but an HTTP(S) address or a machine running
  // `dh listen`, and no alert but by mail and to a Slack webhook.
  test("claims nothing the product does not do", () => {
    const text = home.replace(/<[^>]+>/g, " ").toLowerCase();
    expect(text).toContain("send webhooks");
    expect(home).toContain('href="/docs/sending"');
    expect(home).toContain('href="/docs/sending#add-a-subscriber"');
    for (const claim of [
      "every customer",
      "customers add",
      "customers subscribe",
      "portal",
      "endpoints",
      "filter",
      "throttle",
      "outbound",
      "exponential",
      "one command",
      "/api/events",
      "dh listen 3000",
      "queues",
      "sqs",
      "amazon s3",
      "pub/sub",
      "kafka",
      "rabbitmq",
      "snowflake",
      "datadog",
      "microsoft teams",
      "pagerduty",
      "deploy guide",
      // Verification is a source's to turn on, and a key does not do what
      // only a person may (its workspace, keys, members, saved views).
      "is verified",
      "verified · stored",
      "everything the dashboard",
      // A search reads the first 256 KiB of a body, of up to 5 MiB.
      "any value in its body",
      // A sender's own `webhook-*` headers go as sent, with no signature of
      // ours, and a delivery to a machine is not retried.
      "every delivery to your app",
    ]) {
      expect({ claim, said: text.includes(claim) }).toEqual({
        claim,
        said: false,
      });
    }
    expect(home).toContain('id="send"');
    expect(text).toContain("order.shipped");
    expect(homeHead.title.toLowerCase()).not.toContain("send");
    expect(homeHead.description.toLowerCase()).toContain("send signed events");
  });

  test("has a symbol for every brand it could show", () => {
    for (const key of Object.keys(brands)) {
      expect(home).toContain(`<symbol id="logo-${key}"`);
    }
  });
});

describe("the pricing page", () => {
  it.effect("shows every plan, with what it includes and where it leads", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PricingPage, { links });

      s.expect(HtmlLocator.role("heading", { level: 1 })).toHaveText(
        "Webhook delivery pricing",
      );
      s.expect(Locator.attr("data-slot", "plan")).toHaveCount(plans.length);
      for (const plan of plans) {
        s.expect(
          HtmlLocator.role("heading", {
            level: 2,
            name: new RegExp(plan.name),
          }),
        ).toExist();
        for (const feature of plan.features) {
          s.expect(Locator.text(feature)).toExist();
        }
      }
      s.expect(
        HtmlLocator.role("link", { name: "How plans and usage work" }),
      ).toHaveAttribute("href", links.plansAndUsage);
      s.expect(
        HtmlLocator.role("link", { name: "Open dashboard" }),
      ).toBeAbsent();
      s.expect(
        Locator.text("Plan preview. Paid checkout is unavailable."),
      ).toExist();
    }),
  );

  it.effect(
    "an enabled deployment points owners to the dashboard for checkout",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(PricingPage, { links, billing: true });
        s.expect(
          HtmlLocator.role("link", { name: "Open dashboard" }),
        ).toHaveAttribute("href", "/app");
        s.expect(
          Locator.text(
            "Workspace owners can choose a plan in Settings → Usage.",
          ),
        ).toExist();
      }),
  );

  test("publishes delivery allowances and proportional rates in USD", () => {
    for (const text of [
      "Free",
      "Pro",
      "Scale",
      "$29",
      "$249",
      "10,000 billable deliveries",
      "250,000 billable deliveries",
      "3,000,000 billable deliveries",
      "$8 per 100,000 extra deliveries",
      "$6 per 100,000 extra deliveries",
      "Webhooks refused at 11,000 deliveries",
    ])
      expect(pricing).toContain(text);
    expect(pricing).not.toContain("$49");
    expect(pricing).not.toContain("Most popular");
    expect(pricing).toContain(
      "On paid plans, we bill extra deliveries individually.",
    );
    const guide = rendered.pages.get("/docs/plans-and-usage");
    expect(guide).toContain("275,000");
    expect(guide).toContain("$31");
    expect(guide).toContain("Retry-After");
  });

  it.effect("marks itself in the header, and the home page does not", () =>
    Effect.gen(function* () {
      const site = HtmlLocator.role("navigation", { name: "Site" });
      const pricingLink = Locator.inside(
        site,
        HtmlLocator.role("link", { name: "Pricing" }),
      );

      const s = yield* HtmlScene.make(PricingPage, { links });
      s.expect(pricingLink).toHaveAttribute("aria-current", "page");

      const other = yield* HtmlScene.make(HomePage, { links });
      other.expect(pricingLink).toHaveAttribute("aria-current", false);
    }),
  );

  test("needs no logos, and carries none", () => {
    expect(pricing).not.toContain("<symbol");
  });
});

describe("the page for an unknown address", () => {
  it.effect("says so, and offers the way home", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotFoundPage, { links });

      s.expect(HtmlLocator.role("heading", { level: 1 })).toHaveText(
        "Page not found",
      );
      s.expect(Locator.text("There is no page at this address.")).toExist();
      s.expect(
        HtmlLocator.role("link", { name: "Back to home" }),
      ).toHaveAttribute("href", "/");
    }),
  );
});

describe("the links", () => {
  test("follow the repository they are made for", () => {
    const fork = Links.make("https://example.com/fork", { pricing: "/plans" });

    expect(fork.github).toBe("https://example.com/fork");
    expect(fork.licence).toBe(
      "https://example.com/fork/blob/main/LICENSING.md",
    );
    expect(fork.docs).toBe("/docs");
    expect(fork.pricing).toBe("/plans");
    expect(fork.signUp).toBe("/app/sign-up");
  });
});

test("visitors can review the terms and privacy notice before signing up", () => {
  for (const path of ["/privacy", "/terms"]) {
    expect(home).toContain(`href="${path}"`);
    expect(rendered.pages.get(path)).toContain("mailto:hello@durablehooks.com");
  }
  expect(rendered.pages.get("/privacy")).toContain("PostHog");
  expect(rendered.pages.get("/terms")).toContain("cancellation");
});

test("only configured pages offer analytics and privacy always has the preference control", async () => {
  const enabled = await Effect.runPromise(
    Render.render(links, undefined, undefined, { analytics: true }),
  );
  for (const [path, html] of enabled.pages) {
    if (path.startsWith("/tools")) {
      expect(html).not.toContain("siteAnalytics.js");
      expect(enabled.scripted.has(path)).toBe(false);
      continue;
    }
    expect(html.match(/src="\/assets\/siteAnalytics.js"/g)).toHaveLength(1);
    expect(enabled.scripted.has(path)).toBe(true);
    expect(rendered.pages.get(path)).not.toContain("siteAnalytics.js");
  }
  expect(enabled.pages.get("/privacy")).toContain('id="analytics-choice"');
  expect(enabled.notFound).not.toContain("siteAnalytics.js");
});

test("the tools directory offers all three tasks without loading the verifier", () => {
  const directory = rendered.pages.get("/tools") ?? "";
  expect(directory).toContain("Request inspector");
  expect(directory).toContain('action="/inbox"');
  expect(directory).toContain('href="/tools/payload-generator"');
  expect(directory).toContain('href="/tools/signature-verifier"');
  expect(directory).toContain("32 KiB");
  expect(directory).not.toContain("tools.js");
});

test("the tools link to the coding agent guide and offer a readable local task", () => {
  for (const path of [
    "/tools",
    "/tools/payload-generator",
    "/tools/signature-verifier",
  ]) {
    const html = rendered.pages.get(path) ?? "";
    expect(html).toContain('href="/docs/guides/agents"');
    expect(html).toContain("Copy agent prompt");
    expect(html).toContain("Read the prompt");
    expect(html).toContain("dh trigger");
    expect(html).toContain("--dev");
  }
});
