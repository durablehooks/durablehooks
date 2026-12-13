/** A reader searches from the keyboard, follows a heading and copies the displayed command. */
import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { chromium, liveSurface } from "../../support/Chromium.ts";

test("a reader searches the docs and copies a command", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/docs");
  await expect(screen.getByRole("heading", "Three ways in")).toBeVisible();
  const search = screen.getByRole("button", "Search");
  const field = screen.getByRole("combobox", "Search the docs");
  await search.waitFor();
  await browser.keyboard.press("/");
  await expect(screen.getByRole("dialog", "Search the docs")).toBeVisible();
  await expect(field).toBeFocused();
  await field.pressSequentially("retries");
  await expect(screen.getByRole("status")).toHaveText(/^\d+ results?$/);
  await expect(screen.getByRole("option", { selected: true })).toContainText(
    "Retries",
  );
  await expect(field).toHaveAttribute("aria-expanded", "true");
  await expect(field).toHaveAttribute(
    "aria-activedescendant",
    "docs-search-result-0",
  );
  await field.press("ArrowDown");
  await expect(field).toHaveAttribute(
    "aria-activedescendant",
    "docs-search-result-1",
  );
  await field.press("ArrowUp");
  await expect(field).toHaveAttribute(
    "aria-activedescendant",
    "docs-search-result-0",
  );
  await field.press("Enter");
  await expect(browser).toHaveURL("/docs/deliveries#retries");
  await expect(
    screen.getByText("ten attempts in just under a day", { exact: false }),
  ).toBeVisible();

  // A new page can show its words before the search script is listening.
  await search.waitFor();
  await browser.keyboard.press("Control+k");
  await expect(screen.getByRole("dialog", "Search the docs")).toBeVisible();
  await field.pressSequentially("zzzzqq");
  await expect(screen.getByRole("status")).toContainText("No results for");
  await expect(screen.getByRole("option")).toHaveCount(0);

  // Restrict clipboard access to this test and the local docs origin.
  await liveSurface(chromium)
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: app.baseUrl,
    });
  await app.open("/docs/cli");
  const command = await browser.evaluate(
    () =>
      document.querySelector("[data-docs-code] pre code")?.textContent ?? "",
  );
  expect(command.trim()).toBe("npm install -g durablehooks");
  await screen.getByRole("button", "Copy the code").first().tap();
  await expect(screen.getByText("Copied the code")).toBeVisible();
  await expect
    .poll(() => browser.evaluate(() => navigator.clipboard.readText()))
    .toBe(command);
});

test("the home page leads to a local test or a copyable agent prompt without signing in", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await expect(
    screen.getByRole("heading", "Webhook infrastructure you can count on."),
  ).toBeVisible();
  expect(
    await browser.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await screen.getByRole("link", "Develop locally").tap();
  await expect(browser).toHaveURL("/#local");
  await screen.getByRole("link", "Try it locally").tap();
  await expect(browser).toHaveURL("/docs/local-development");
  await expect(
    screen.getByRole("heading", "Try a failed delivery"),
  ).toBeVisible();
  expect(
    await browser.evaluate(
      () =>
        document
          .querySelector("[data-docs-code] pre code")
          ?.textContent?.trim() ?? null,
    ),
  ).toBe("npx durablehooks@latest demo");
  await app.open("/");
  await screen.getByRole("link", "Develop locally").tap();
  await screen.getByRole("link", "Set up with an agent").tap();
  await expect(browser).toHaveURL(
    "/docs/local-development#with-a-coding-agent",
  );
  await expect(
    screen.getByRole("heading", "With a coding agent"),
  ).toBeVisible();
  expect(
    await browser.evaluate(() =>
      Array.from(document.querySelectorAll("[data-docs-code] pre code")).some(
        (code) =>
          code.textContent?.includes("Build a local handler") &&
          code.textContent.includes("--fault tampered"),
      ),
    ),
  ).toBe(true);
});

test("inspect an example webhook and replay only its failed delivery", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("link", "Receive webhooks").tap();
  await expect(browser).toHaveURL("/#receive");
  await screen.getByRole("button", "View payload").tap();
  await expect(
    screen.getByText('"amount_paid": 1500', { exact: false }),
  ).toBeVisible();
  await screen.getByRole("button", "Close payload").tap();
  await screen.getByText("Try invalid signature", { exact: true }).tap();
  await expect(
    screen.getByText("Signature mismatch", { exact: true }),
  ).toBeVisible();
  await expect(
    screen.getByText("No deliveries", { exact: true }),
  ).toBeVisible();
  await screen.getByText("Reset example", { exact: true }).first().tap();
  await expect(
    screen.getByText("Signature mismatch", { exact: true }),
  ).not.toBeVisible();

  await screen.getByRole("link", "Replay").tap();
  await expect(browser).toHaveURL("/#deliver");
  const statuses = () =>
    browser.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          "[data-slot=example-delivery] [data-destination]",
        ),
      )
        .filter((row) => row.checkVisibility())
        .map((row) => row.innerText.replace(/\s+/g, " ").trim()),
    );
  const original = await statuses();
  expect(original.length).toBe(2);
  expect(original[0]).toMatch(/billing.*1 attempt.*503/i);
  expect(original[1]).toMatch(/analytics.*1 attempt.*200/i);
  await screen.getByText("Replay delivery", { exact: true }).tap();
  await expect(
    screen.getByText("2 of 2 delivered", { exact: true }),
  ).toBeVisible();
  const after = await statuses();
  expect(after[0]).toMatch(/billing.*2 attempts.*503.*204/i);
  expect(after[1]).toBe(original[1]);
  await screen.getByText("Reset example", { exact: true }).last().tap();
  expect(await statuses()).toEqual(original);
});

test("workflow previews keep the page still", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/#forward");
  const top = () =>
    browser.evaluate(
      () =>
        document.getElementById("production-heading")?.getBoundingClientRect()
          .top ?? null,
    );
  await expect(
    screen.getByText("Route by source", { exact: true }),
  ).toBeVisible();
  const start = await top();
  expect(start).not.toBe(null);
  await screen.getByText("Signing", { exact: true }).tap();
  await expect(
    screen.getByText("webhook-signature", { exact: true }),
  ).toBeVisible();
  expect(await top()).toBe(start);
  await screen.getByRole("link", "Monitor").tap();
  await screen.getByText("Alerts", { exact: true }).tap();
  await expect(
    screen.getByText("Failure alerts", { exact: true }),
  ).toBeVisible();
  expect(await top()).toBe(start);
});

test("the mobile menu stays in reach after scrolling and clears the selected workflow", async ({
  app,
  browser,
}) => {
  await app.open("/");
  const menuFits = await browser.evaluate(() => {
    window.scrollTo(0, window.innerHeight);
    document.querySelector<HTMLElement>("header summary")?.click();
    const menu = document
      .querySelector("header details nav")
      ?.getBoundingClientRect();
    return (
      window.scrollY > 0 &&
      !!menu &&
      menu.height > 0 &&
      menu.top >= 0 &&
      menu.bottom <= window.innerHeight
    );
  });
  expect(menuFits).toBe(true);
  await browser.evaluate(() => {
    document
      .querySelector<HTMLAnchorElement>('header details a[href="/#receive"]')
      ?.click();
    return null;
  });
  await expect(browser).toHaveURL("/#receive");
  expect(
    await browser.evaluate(() => {
      const menu = document
        .querySelector("header details nav")
        ?.getBoundingClientRect();
      const workflows = document
        .querySelector('nav[aria-label="Webhook workflows"]')
        ?.getBoundingClientRect();
      return (
        !!menu &&
        !!workflows &&
        workflows.top >= menu.bottom &&
        workflows.bottom < window.innerHeight
      );
    }),
  ).toBe(true);
});
