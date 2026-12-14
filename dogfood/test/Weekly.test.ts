/** Weekly review must flag gaps without echoing private analytics in CI. */
import { expect, test } from "bun:test";
import { weekly } from "../ops/Weekly.ts";

const env = { MCP_POSTHOG_QUERY_KEY: "private", MCP_POSTHOG_PROJECT: "12345" };
test("automated reads never stand in for operator outcomes", async () => {
  const { summary, hours, totals } = await weekly(env, (url, init) => {
    expect(url).toBe("https://eu.posthog.com/api/projects/12345/query/");
    expect(init.redirect).toBe("error");
    expect(init.body).toContain("INTERVAL 7 DAY");
    return Promise.resolve(
      Response.json({
        results: [
          ["mcp probe successful reads", 9876, 165],
          ["mcp dogfood api fallbacks", 321, 12],
          ["mcp dogfood missing capabilities", 1, 1],
        ],
      }),
    );
  });
  expect(hours).toBe(165);
  expect(totals.get("mcp dogfood api fallbacks")).toBe(321);
  expect(summary).toContain("missing hours");
  const probeOnly = await weekly({ ...env, CI: "true" }, (_, init) => {
    expect(init.body).not.toContain("mcp dogfood");
    return Promise.resolve(
      Response.json({ results: [["mcp probe successful reads", 9876, 165]] }),
    );
  });
  expect(summary).toBe(probeOnly.summary);
  const { findings } = await weekly(env, () =>
    Promise.resolve(
      Response.json({
        results: [
          ["mcp dogfood api fallbacks", 321, 12],
          ["mcp dogfood missing capabilities", 1, 1],
        ],
      }),
    ),
  );
  expect(findings).toContain("missing capabilities");
  expect(findings).toContain("fallback");
  expect(findings).toContain("unknown");
  expect(summary).not.toMatch(/9876|321|12345|private\b/);
});
test("rejects unexpected event names and refuses to send a key to a configured arbitrary URL", async () => {
  let calls = 0;
  const request = () => {
    calls++;
    return Promise.resolve(
      Response.json({ results: [["untrusted text", 1, 1]] }),
    );
  };
  await expect(weekly(env, request)).rejects.toThrow();
  await expect(
    weekly(
      { ...env, DURABLEHOOKS_POSTHOG_HOST: "https://example.com" },
      request,
    ),
  ).rejects.toThrow();
  expect(calls).toBe(1);
});
