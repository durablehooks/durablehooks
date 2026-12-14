/** Enroll the independent probe with normal public-client consent. Keep
 * credentials off stdout, out of the checkout and out of browser URLs. */
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";

const issuer = "https://durablehooks.com";
const resource = issuer + "/mcp";
const opaque = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));
const Registration = Schema.Struct({ client_id: opaque });
const Grant = Schema.Struct({
  scope: Schema.Literal("webhooks:read"),
  token_type: Schema.Literal("Bearer"),
  refresh_token: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
  ),
});
const random = () => randomBytes(32).toString("base64url");

export async function enroll(
  post: (url: string, init: RequestInit) => Promise<Response>,
  show: (url: string) => void,
) {
  const state = random();
  const verifier = random();
  const callback = Promise.withResolvers<string>();
  const timer = setTimeout(() => callback.reject(), 600_000);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const params = url.searchParams;
      const headers = {
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      };
      if (
        request.method !== "GET" ||
        url.origin !== server.url.origin ||
        url.pathname !== "/callback" ||
        params.get("iss") !== issuer ||
        params.get("state") !== state
      )
        return new Response(null, { status: 400, headers });
      const code = params.get("code");
      if (params.has("error") || !Schema.is(opaque)(code)) {
        callback.reject();
        return new Response("Access declined.", { status: 403, headers });
      }
      callback.resolve(code);
      return new Response("Return to your terminal to finish enrollment.", {
        headers,
      });
    },
  });
  try {
    const redirect_uri = server.url.origin + "/callback";
    const send = async (endpoint: string, body: BodyInit, type: string) => {
      const result = await post(resource + endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: { "content-type": type },
        body,
      });
      if (!result.ok) throw new Error("Enrollment failed");
      return result.json() as Promise<unknown>;
    };
    const { client_id } = Schema.decodeUnknownSync(Registration)(
      await send(
        "/register",
        JSON.stringify({
          client_name: "Durablehooks hourly probe",
          redirect_uris: [redirect_uri],
          token_endpoint_auth_method: "none",
        }),
        "application/json",
      ),
    );
    const common = { client_id, redirect_uri, resource };
    show(
      resource +
        "/authorize?" +
        new URLSearchParams({
          ...common,
          response_type: "code",
          state,
          scope: "webhooks:read",
          code_challenge_method: "S256",
          code_challenge: createHash("sha256")
            .update(verifier)
            .digest("base64url"),
        }).toString(),
    );
    const code = await callback.promise;
    const { refresh_token } = Schema.decodeUnknownSync(Grant)(
      await send(
        "/token",
        new URLSearchParams({
          ...common,
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
        }),
        "application/x-www-form-urlencoded",
      ),
    );
    return {
      MCP_PROBE_CLIENT_ID: client_id,
      MCP_PROBE_REFRESH_TOKEN: refresh_token,
    };
  } finally {
    clearTimeout(timer);
    await server.stop();
  }
}
if (import.meta.main) {
  try {
    const grant = await enroll(fetch, (url) =>
      console.log(
        "Choose the isolated probe environment and read-only access.\n" + url,
      ),
    );
    const path = join(await mkdtemp(join(tmpdir(), "dh-probe-")), "grant.env");
    await writeFile(
      path,
      Object.entries(grant)
        .map(([k, v]) => k + "=" + v + "\n")
        .join(""),
      { mode: 0o600, flag: "wx" },
    );
    console.log(
      "Private grant file saved to " +
        path +
        ". Import into production secrets and remove it.",
    );
  } catch {
    console.error(
      "Enrollment failed or timed out. Check Connected apps and revoke any unused grant.",
    );
    process.exitCode = 1;
  }
}
