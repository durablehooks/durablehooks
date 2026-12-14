/** A real loopback browser callback with a synthetic OAuth issuer. */
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { enroll } from "../ops/Enroll.ts";

const id = "a".repeat(43);
const refresh = id + "." + id;
const authorize = async (scope: string) => {
  let challenge = "";
  let wrongState = 0;
  let wrongIssuer = 0;
  const result = await enroll(
    (url, init) => {
      expect(init.redirect).toBe("error");
      if (url.endsWith("/register"))
        return Promise.resolve(Response.json({ client_id: id }));
      expect(url).toBe("https://durablehooks.com/mcp/token");
      if (!(init.body instanceof URLSearchParams))
        throw new Error("Unexpected token request");
      const params = init.body;
      expect(params.get("code")).toBe(id);
      expect(
        createHash("sha256")
          .update(params.get("code_verifier") ?? "")
          .digest("base64url"),
      ).toBe(challenge);
      return Promise.resolve(
        Response.json({
          scope,
          token_type: "Bearer",
          refresh_token: refresh,
        }),
      );
    },
    (url) => {
      const query = new URL(url).searchParams;
      expect(query.get("scope")).toBe("webhooks:read");
      challenge = query.get("code_challenge") ?? "";
      const target = new URL(query.get("redirect_uri")!);
      const send = (iss: string, state: string) => {
        target.search = new URLSearchParams({
          iss,
          state,
          code: id,
        }).toString();
        return fetch(target);
      };
      const state = query.get("state")!;
      void (async () => {
        wrongState = (await send("https://durablehooks.com", "other")).status;
        wrongIssuer = (await send("https://wrong.example", state)).status;
        await send("https://durablehooks.com", state);
      })();
    },
  );
  expect([wrongState, wrongIssuer]).toEqual([400, 400]);
  return result;
};
test("enrollment binds issuer, state and verifier and keeps only the read grant", async () => {
  expect(await authorize("webhooks:read")).toEqual({
    MCP_PROBE_CLIENT_ID: id,
    MCP_PROBE_REFRESH_TOKEN: refresh,
  });
  await expect(authorize("webhooks:read deliveries:replay")).rejects.toThrow();
});
