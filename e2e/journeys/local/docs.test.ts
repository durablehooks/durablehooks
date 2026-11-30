/**
 * A reader of the docs finds a page by searching, from the keyboard, and
 * copies a command from a code block.
 *
 * The documented promise (docs/definition.md, "Docs"): the docs are pages
 * at `/docs` on the web address, and search, copying code and the outline
 * come with one small script. The search opens with `/` or Ctrl+K, is
 * driven from the keyboard, and its results lead to a page and heading.
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import * as Chrome from "../../support/Chrome.ts";
import { eventually } from "../../support/Eventually.ts";
import { inChrome } from "../../support/InChrome.ts";
import { OpenStack } from "../../support/LocalStack.ts";

inChrome("a reader searches the docs and copies a command", (chromePath) =>
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const page = yield* Chrome.launch(chromePath);
    yield* page.navigate(`${open.webUrl}/docs`);
    yield* page.says("Three ways in");

    // The script shows the search control; it opens from the keyboard.
    yield* page.shows("[data-docs-search-open]:not([hidden])");
    yield* page.press("/");
    yield* page.shows("dialog[data-docs-search][open]");
    expect(yield* page.evaluate("document.activeElement.id")).toBe(
      "docs-search-input",
    );

    // A word, typed, and the results it finds, the first one chosen.
    yield* page.type("retries");
    yield* page.shows("[data-docs-search-results] [role=option]");
    const status = yield* page.text("[data-docs-search-status]");
    expect(status).toMatch(/^\d+ results?$/);
    const first = yield* page.text(
      "[data-docs-search-results] [aria-selected=true]",
    );
    expect(first).toContain("Retries");
    expect(
      yield* page.evaluate(
        `document.getElementById("docs-search-input").getAttribute("aria-activedescendant")`,
      ),
    ).toBe("docs-search-result-0");
    expect(
      yield* page.evaluate(
        `document.getElementById("docs-search-input").getAttribute("aria-expanded")`,
      ),
    ).toBe("true");

    // The arrows move the choice, and back.
    yield* page.press("ArrowDown");
    yield* page.press("ArrowUp");
    expect(
      yield* page.evaluate(
        `document.getElementById("docs-search-input").getAttribute("aria-activedescendant")`,
      ),
    ).toBe("docs-search-result-0");

    // Enter follows it to the page and the heading.
    yield* page.press("Enter");
    yield* eventually(
      Effect.flatMap(
        page.evaluate("location.pathname + location.hash"),
        (where) =>
          where === "/docs/deliveries#retries"
            ? Effect.void
            : Effect.fail(new Error(`at ${String(where)}`)),
      ),
      { what: "the reader to be at the Retries heading", within: "15 seconds" },
    );
    yield* page.says("ten attempts in just under a day");

    // A word nothing has, said in words. Enter loaded a new document, whose
    // words are in its markup but whose script runs after: a key pressed
    // before it has is heard by nobody, so wait for the control it shows.
    yield* page.shows("[data-docs-search-open]:not([hidden])");
    yield* page.press("k", { ctrl: true });
    yield* page.shows("dialog[data-docs-search][open]");
    yield* page.type("zzzzqq");
    yield* page.says("No results for");

    // A code block's copy button copies the command, and says so.
    yield* page.navigate(`${open.webUrl}/docs/cli`);
    yield* page.allowClipboard(open.webUrl);
    yield* page.shows("[data-docs-copy]:not([hidden])");
    const command = yield* page.text("[data-docs-code] pre code");
    yield* page.tap("[data-docs-copy]");
    yield* page.shows("[data-docs-live]");
    yield* eventually(
      Effect.flatMap(page.text("[data-docs-live]"), (said) =>
        said === "Copied the code"
          ? Effect.void
          : Effect.fail(new Error(`said "${said}"`)),
      ),
      { what: "the copy to be announced", within: "5 seconds" },
    );
    expect(yield* page.evaluate("navigator.clipboard.readText()")).toBe(
      command,
    );
  }),
);
