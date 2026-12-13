/** Simulate the deployed site and IndexNow without contacting either. */
import { expect, test } from "bun:test";
import { Effect, Option } from "effect";
import * as Site from "../../apps/web/src/worker/Site.ts";
import { defaults } from "../../apps/web/src/site/Links.ts";
import { notify } from "../indexnow.ts";
import { key, origin } from "../../apps/web/src/site/IndexNow.ts";

const testSite = (paths: string[], status = 200) => {
  const submissions: unknown[] = [];
  const request = async (url: string, init?: RequestInit) => {
    if (url === origin + "/" + key + ".txt") return new Response(key);
    if (url === origin + "/sitemap.xml")
      return new Response(
        "<urlset>" +
          paths
            .map((path) => "<url><loc>" + origin + path + "</loc></url>")
            .join("") +
          "</urlset>",
      );
    if (url === "https://api.indexnow.org/indexnow") {
      submissions.push(await new Request(url, init).json());
      return new Response(null, { status });
    }
    expect(init?.method).toBe("HEAD");
    return new Response(null, {
      headers: { etag: '"new"', "content-type": "text/html" },
    });
  };
  return { request, submissions };
};

test("IndexNow submits only deployed changes and skips unchanged deploys", async () => {
  const { request, submissions } = testSite(["/", "/tools", "/docs/cli"], 202);
  const previous = { [origin + "/"]: '"new"', [origin + "/tools"]: '"old"' };
  const next = await notify(previous, request);
  expect(submissions).toEqual([
    {
      host: "durablehooks.com",
      key,
      urlList: [origin + "/tools", origin + "/docs/cli"],
    },
  ]);
  await notify(next, request);
  expect(submissions).toHaveLength(1);
});
test("a refused update cannot advance the saved snapshot", async () => {
  await expect(notify({}, testSite(["/"], 429).request)).rejects.toThrow("429");
});
test("a private or malformed sitemap never triggers a submission", async () => {
  for (const path of [
    "/app/private",
    "/inbox",
    "/docs?token=private",
    "/docs/../app/private",
    "/docs/a.md",
    "@other.example/",
  ]) {
    const { request, submissions } = testSite(["/", path]);
    await expect(notify({}, request)).rejects.toThrow();
    expect(submissions).toEqual([]);
  }
});

test("the production sitemap and ownership file work together without submitting alternates", async () => {
  const site = await Effect.runPromise(
    Site.render(defaults, Option.some(origin)),
  );
  const submissions: unknown[] = [];
  const snapshot = await notify({}, async (url, init) => {
    if (url === "https://api.indexnow.org/indexnow") {
      submissions.push(await new Request(url, init).json());
      return new Response(null, { status: 200 });
    }
    expect(new URL(url).origin).toBe(origin);
    const { status, headers, body } = site.respond({
      method: init?.method ?? "GET",
      path: new URL(url).pathname,
    });
    return new Response(body, { status, headers });
  });
  expect(submissions).toHaveLength(1);
  expect(Object.keys(snapshot)).toContain(
    origin + "/tools/webhook-signature-verifier",
  );
  expect(Object.keys(snapshot)).not.toContain(origin + "/docs/cli.md");
});
