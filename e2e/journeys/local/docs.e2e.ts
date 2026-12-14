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
  await screen.getByRole("button", "Copy Markdown").tap();
  await expect
    .poll(() => browser.evaluate(() => navigator.clipboard.readText()))
    .toContain("## Install the CLI");
});

test("the home page leads to a local test or a copyable agent prompt without signing in", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await expect(
    screen.getByRole(
      "heading",
      "The reliable webhook platform for developers.",
    ),
  ).toBeVisible();
  expect(
    await browser.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await screen.getByRole("radio", "Develop locally").tap();
  await expect(browser).toHaveURL("/");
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
  await screen.getByRole("radio", "Develop locally").tap();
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
  await screen.getByRole("radio", "Receive webhooks").tap();
  await expect(browser).toHaveURL("/");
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

  await screen.getByRole("radio", "Replay").tap();
  await expect(browser).toHaveURL("/");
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
  // Measure the examples with the same fonts before and after the switch.
  await browser.evaluate(async () => {
    await document.fonts.ready;
    return null;
  });
  const start = await top();
  expect(start).not.toBe(null);
  await screen.getByText("Signing", { exact: true }).tap();
  await expect(
    screen.getByText("webhook-signature", { exact: true }),
  ).toBeVisible();
  expect(await top()).toBe(start);
  const previous = await browser.evaluate(() => ({
    length: history.length,
    y: window.scrollY,
  }));
  await screen.getByRole("radio", "Monitor").tap();
  await expect(browser).toHaveURL("/#forward");
  expect(
    await browser.evaluate(() => ({
      length: history.length,
      y: window.scrollY,
    })),
  ).toEqual(previous);
  await screen.getByText("Alerts", { exact: true }).tap();
  await expect(
    screen.getByText("Failure alerts", { exact: true }),
  ).toBeVisible();
  expect(await top()).toBe(start);
});

test("the mobile menu stays in reach after scrolling and leaves the product list visible", async ({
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
      .querySelector<HTMLAnchorElement>('header details a[href="/#product"]')
      ?.click();
    return null;
  });
  await expect(browser).toHaveURL("/#product");
  expect(
    await browser.evaluate(() => {
      const menu = document
        .querySelector("header details nav")
        ?.getBoundingClientRect();
      const workflows = document
        .querySelector('[aria-label="Webhook workflows"]')
        ?.getBoundingClientRect();
      return (
        !!menu &&
        !!workflows &&
        workflows.top >= menu.bottom &&
        workflows.top < window.innerHeight
      );
    }),
  ).toBe(true);
});

test("a developer can start a customer integration before signing in", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("radio", "Send webhooks").tap();
  await expect(browser).toHaveURL("/");
  await screen.getByRole("button", "View publish request").tap();
  await expect(
    screen.getByText('"type": "order.shipped"', { exact: false }),
  ).toBeVisible();
  await screen.getByRole("button", "Close publish-request").tap();

  await screen.getByRole("button", "Get started").last().tap();
  await expect(browser).toHaveURL("/");
  await expect(
    screen.getByRole("dialog", "What do you want to do?"),
  ).toBeVisible();
  await expect(screen.getByRole("button", "Get a test URL")).toBeVisible();
  await liveSurface(chromium)
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: app.baseUrl,
    });
  const copy = screen.getByRole("button", "Copy prompt for agent");
  await expect(copy).toHaveCount(2);
  await copy.first().tap();
  await expect
    .poll(() => browser.evaluate(() => navigator.clipboard.readText()))
    .toContain("Help me receive webhooks");
  await expect(screen.getByRole("button", "Copied")).toBeVisible();
  await copy.last().tap();
  await expect
    .poll(() => browser.evaluate(() => navigator.clipboard.readText()))
    .toContain("Help me publish webhooks");
  await expect(browser).toHaveURL("/");
  await screen.getByRole("link", "See how to send").tap();
  await expect(browser).toHaveURL("/docs/sending#add-a-subscriber");
  await expect(screen.getByRole("heading", "Add a subscriber")).toBeVisible();
  await screen.getByText("Read the prompt").tap();
  await expect(
    screen.getByText("Use a local stub and synthetic data.", { exact: false }),
  ).toBeVisible();
});

test("quickstart opens in place and Escape returns to the same workflow", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("radio", "Send webhooks").tap();
  await browser.evaluate(async () => {
    await document.fonts.ready;
    return null;
  });
  const before = await browser.evaluate(() => ({
    length: history.length,
    y: window.scrollY,
  }));
  await screen.getByRole("button", "Get started").first().tap();
  const choices = screen.getByRole("dialog", "What do you want to do?");
  await expect(choices).toBeVisible();
  await expect(
    screen.getByText("npx durablehooks init", { exact: true }),
  ).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(choices).not.toBeVisible();
  await expect(
    screen.getByRole("button", "View publish request"),
  ).toBeVisible();
  await expect(browser).toHaveURL("/");
  expect(
    await browser.evaluate(() => ({
      length: history.length,
      y: window.scrollY,
    })),
  ).toEqual(before);
  await screen.getByRole("button", "Connect your app").tap();
  await screen.getByRole("button", "Close quickstart").tap();
  await expect(choices).not.toBeVisible();
});

test("open edited JSON in a private workspace without transferring the signing secret", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/tools/signature-verifier");
  const page = liveSurface(chromium).page();
  await page.locator("#payload").fill('{"amount":4201}');
  await page.locator("#secret").fill("example-secret-do-not-submit");
  await screen.getByRole("button", "Open JSON in Durablehooks").tap();
  await expect(screen.getByRole("heading", "Activity")).toBeVisible();
  expect(await page.locator("#payload").inputValue()).toBe('{"amount":4201}');
  expect(
    await browser.evaluate(() =>
      document.documentElement.outerHTML.includes(
        "example-secret-do-not-submit",
      ),
    ),
  ).toBe(false);
});

test("work with a provider payload, replay a delivery and keep the same capture URL", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/inbox/workspace");
  await expect(browser).toHaveURL("/start");
  const click = async (name: string) => screen.getByRole("button", name).tap();
  await click("Try Durablehooks");
  await expect(browser).toHaveURL("/inbox/workspace");
  const url = await browser.evaluate(
    () => document.querySelector("#capture")?.textContent ?? "",
  );
  expect(url.includes("/try/")).toBe(true);
  await screen.getByRole("link", "GitHub").tap();
  const payload = screen.getByRole("textbox", "JSON payload");
  await payload.fill('{"ref":"refs/heads/feature"}');
  await click("Send test webhook");
  await expect(screen.getByText("503", { exact: true })).toBeVisible();
  await click("Replay failed delivery");
  await expect(screen.getByText("1 access grant")).toBeVisible();
  await click("Replay delivery");
  await expect(screen.getByText("Duplicate ignored")).toBeVisible();
  await click("Test invalid signature");
  await expect(screen.getByText("1 held · Signature mismatch")).toBeVisible();
  await screen.getByRole("link", "Connections").tap();
  await screen.getByText("Analytics only").tap();
  await click("Save routing");
  await expect(screen.getByText("Routing saved")).toBeVisible();
  await screen.getByRole("link", "Send").tap();
  await click("Publish invoice.paid");
  await expect(screen.getByText("Subscriber", { exact: true })).toBeVisible();
  await screen.getByRole("link", "Receive").tap();
  await expect(screen.getByText("Send a POST to your test URL")).toBeVisible();
  await screen.getByRole("link", "Activity").tap();
  expect(
    await browser.evaluate(
      () =>
        document.querySelector<HTMLTextAreaElement>("#payload")?.value ?? "",
    ),
  ).toBe('{"ref":"refs/heads/feature"}');
  expect(
    await browser.evaluate(
      () => document.querySelector("#capture")?.textContent ?? "",
    ),
  ).toBe(url);
});

test("a visitor receives a provider POST in a private inbox without signing in", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/");
  await screen.getByRole("button", "Get started").last().tap();
  await screen.getByRole("button", "Get a test URL").tap();
  await expect(browser).toHaveURL("/inbox");
  await expect(screen.getByRole("button", "Copy URL")).toBeVisible();
  const url = await browser.evaluate(
    () => document.querySelector("#capture")?.textContent ?? "",
  );
  const address = new URL(url);
  expect(address.hostname).toBe(new URL(app.baseUrl).hostname);
  expect(address.pathname.startsWith("/try/")).toBe(true);
  const response = await fetch(url, {
    method: "POST",
    body: "invoice.paid <script>test</script>",
  });
  expect(response.status).toBe(200);
  await expect(
    screen.getByText("invoice.paid <script>test</script>"),
  ).toBeVisible();
  await app.open("/start");
  await screen.getByRole("button", "Get a test URL").tap();
  await expect(
    screen.getByText("invoice.paid <script>test</script>"),
  ).toBeVisible();
});

test("a reader can copy a local task without expanding a long prompt", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/docs/guides/duplicates");
  await liveSurface(chromium)
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: app.baseUrl,
    });
  const prompt = screen.getByText("Find the webhook handler", { exact: false });
  await expect(prompt).not.toBeVisible();
  await screen.getByRole("button", "Copy prompt for agent").tap();
  await expect(screen.getByText("Copied the prompt")).toBeVisible();
  await expect
    .poll(() => browser.evaluate(() => navigator.clipboard.readText()))
    .toContain("two concurrent copies");
  await screen.getByText("Read the prompt").tap();
  await expect(prompt).toBeVisible();
});

test("verify GitHub and Shopify examples locally and catch a changed body", async ({
  app,
  screen,
}) => {
  await app.open("/tools");
  await screen.getByRole("link", "Signature verifier").tap();
  const page = liveSurface(chromium).page();
  const payload = page.getByLabel("Raw request body");
  const check = screen.getByRole("button", "Check signature");
  const result = screen.getByRole("status");
  for (const example of [
    {
      provider: "GitHub",
      header: "X-Hub-Signature-256",
      key: "It's a Secret to Everybody",
      body: "Hello, World!",
      signature:
        "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17",
    },
    {
      provider: "Shopify",
      header: "X-Shopify-Hmac-Sha256",
      key: "shpss_example_app_secret",
      body: '{"id":820982911946154508,"email":"jon@example.com"}',
      signature: "Pkjpl1OJ9gqYrW1lyJQrFwhMiXeTvMwvcevM3CSeVlg=",
    },
  ]) {
    await screen.getByRole("radio", example.provider).tap();
    await payload.fill(example.body);
    await page.getByLabel("Test signing secret").fill(example.key);
    await page.getByLabel(example.header).fill(example.signature);
    await check.tap();
    await expect(result).toContainText("Signature matches");
    await payload.fill(example.body + " ");
    await check.tap();
    await expect(result).toContainText("mismatch");
    await screen.getByRole("button", "Generate sample").tap();
    await expect(result).toContainText("Signature generated");
    await check.tap();
    await expect(result).toContainText("Signature matches");
    await screen.getByRole("button", "Clear").tap();
    await check.tap();
    await expect(result).toContainText("Enter a body");
  }
});

test("generate a payload, verify a signed sample and open the tester from the tools navigation", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/tools/payload-generator");
  const page = liveSurface(chromium).page();
  await screen
    .getByRole("radio", "invoice.payment_failed", { exact: false })
    .tap();
  await expect(screen.getByRole("status")).toContainText("Signature generated");
  expect(await page.getByLabel("Raw request body").inputValue()).toContain(
    "invoice.payment_failed",
  );
  await screen.getByRole("radio", "Shopify").tap();
  await screen.getByRole("button", "Generate sample").tap();
  expect(await page.getByLabel("Raw request body").inputValue()).toContain(
    '"financial_status": "paid"',
  );
  await liveSurface(chromium)
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: app.baseUrl,
    });
  await screen.getByRole("button", "Copy payload").tap();
  await expect(screen.getByRole("status")).toContainText("Payload copied");
  expect(await browser.evaluate(() => navigator.clipboard.readText())).toBe(
    await page.getByLabel("Raw request body").inputValue(),
  );
  const generated = await page.getByLabel("Raw request body").inputValue();
  await screen.getByRole("button", "Copy signature value").tap();
  await expect(screen.getByRole("status")).toContainText("Signature copied");
  const value = await browser.evaluate(() => navigator.clipboard.readText());
  await screen.getByRole("link", "Signature verifier").tap();
  await screen.getByRole("radio", "Shopify").tap();
  await expect(screen.getByRole("status")).toContainText("Signature generated");
  await page.getByLabel("Raw request body").fill(generated);
  await page.getByLabel("X-Shopify-Hmac-Sha256").fill(value);
  await screen.getByRole("button", "Check signature").tap();
  await expect(screen.getByRole("status")).toContainText("Signature matches");
  await screen.getByRole("button", "Generate sample").tap();
  await expect(screen.getByRole("status")).toContainText("Signature generated");
  await screen.getByRole("button", "Check signature").tap();
  await expect(screen.getByRole("status")).toContainText("Signature matches");
  await screen.getByRole("link", "All tools").tap();
  await expect(screen.getByRole("button", "Get a test URL")).toBeVisible();
});

test("Stripe distinguishes stale timestamps from edits to the signed bytes", async ({
  app,
  screen,
}) => {
  await app.open("/tools/signature-verifier#stripe");
  const result = screen.getByRole("status");
  await expect(result).toContainText("Signature matches");
  await screen.getByRole("radio", "Changed body").tap();
  await expect(result).toContainText("Signature mismatch");
  await screen.getByRole("radio", "Expired timestamp").tap();
  await expect(result).toContainText("Signature matches. Timestamp expired");
  await screen.getByRole("button", "Check at example arrival time").tap();
  await expect(result).toContainText("Checked at the supplied arrival time");
  await screen.getByRole("button", "Change one byte").tap();
  await expect(result).toContainText("Signature mismatch");
  const page = liveSurface(chromium).page();
  await page.getByLabel("Raw request body").fill("keep this body");
  await page.getByLabel("Test signing secret").fill("keep this test secret");
  await screen.getByRole("radio", "GitHub").tap();
  expect(await page.getByLabel("Raw request body").inputValue()).toBe(
    "keep this body",
  );
  expect(await page.getByLabel("Test signing secret").inputValue()).toBe(
    "keep this test secret",
  );
  await expect(result).toContainText("Inputs preserved");
  await screen.getByRole("button", "Clear").tap();
  expect(await page.getByLabel("Test signing secret").inputValue()).toBe("");
  expect(await page.getByLabel("Raw request body").inputValue()).toBe("");
});

test("inspect and copy the raw body after formatting an untrusted request", async ({
  app,
  browser,
  screen,
}) => {
  await app.open("/tools");
  await screen.getByRole("button", "Get a test URL").tap();
  await expect(browser).toHaveURL("/inbox");
  const url = await browser.evaluate(
    () => document.querySelector("#capture")?.textContent ?? "",
  );
  const raw = '{"id":820982911946154508,"text":"<script>test</script>"}\r\n';
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw,
  });
  expect(response.status).toBe(200);
  await screen.getByRole("link", "Refresh").tap();
  await screen.getByRole("button", "Format JSON").tap();
  await expect(
    screen.getByText('"id": 820982911946154508', { exact: false }),
  ).toBeVisible();
  await liveSurface(chromium)
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: app.baseUrl,
    });
  await screen.getByRole("button", "Copy raw body").tap();
  await expect(screen.getByRole("button", "Copied")).toBeVisible();
  expect(await browser.evaluate(() => navigator.clipboard.readText())).toBe(
    raw,
  );
  await screen.getByText("Try with cURL").tap();
  const command = await browser.evaluate(
    () => document.querySelector("[data-export] pre")?.textContent ?? "",
  );
  expect(command).toContain("--data-binary @body.json");
  expect(command).not.toContain(url);
  expect(command).not.toContain("script");
  await screen.getByRole("button", "Copy agent prompt").tap();
  await expect(screen.getByRole("button", "Prompt copied")).toBeVisible();
  const task = await browser.evaluate(() => navigator.clipboard.readText());
  expect(task).toContain("dh trigger");
  expect(task).not.toContain(url);
  expect(task).not.toContain("820982911946154508");
});

test("copy a local agent task from a selected example without including private inputs", async ({
  app,
  browser,
  screen,
}) => {
  const surface = liveSurface(chromium);
  await surface
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: app.baseUrl,
    });
  const copy = async () => {
    await screen.getByRole("button", "Copy agent prompt").tap();
    await expect(screen.getByRole("button", "Prompt copied")).toBeVisible();
    return browser.evaluate(() => navigator.clipboard.readText());
  };
  await app.open("/tools");
  expect(await copy()).toContain("--dev");
  await screen.getByRole("link", "Signature verifier").tap();
  await screen
    .getByRole("radio", "invoice.payment_failed", { exact: false })
    .tap();
  await screen.getByRole("radio", "Expired timestamp").tap();
  const page = surface.page();
  await page.getByLabel("Raw request body").fill("private-body");
  await page.getByLabel("Test signing secret").fill("private-secret");
  await page.getByLabel("Stripe-Signature").fill("private-signature");
  const stale = await copy();
  expect(stale).toContain(
    "dh trigger stripe invoice.payment_failed --dev --fault stale",
  );
  expect(stale).toContain(
    "dh trigger stripe invoice.payment_failed --dev --repeat 2",
  );
  expect(stale).not.toContain("private-");
  await screen.getByRole("radio", "Changed body").tap();
  const changed = await copy();
  expect(changed).toContain("--dev --fault tampered");
  expect(changed).not.toContain("--fault stale");
  await screen.getByRole("link", "Payload generator").tap();
  await screen.getByRole("radio", "Shopify").tap();
  const valid = await copy();
  expect(valid).toContain("dh trigger shopify orders/paid --dev --repeat 2");
  expect(valid).not.toContain("--fault");
});
