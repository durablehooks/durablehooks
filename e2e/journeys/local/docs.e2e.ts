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
  expect(command).toContain("dh login");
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
    screen.getByRole("heading", "Webhooks from localhost to production."),
  ).toBeVisible();
  expect(
    await browser.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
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
  ).toBe("dh demo");
  await app.open("/");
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
