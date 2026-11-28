/**
 * The control plane's one document: which paths get it, and the headers it
 * is sent with.
 */
import { describe, expect, it } from "bun:test";
import * as AdminShell from "../src/AdminShell.ts";

const open = (path: string, method = "GET") =>
  AdminShell.respond({ method, path });

describe("the control plane's document", () => {
  for (const path of [
    "/",
    "/log",
    "/sign-up",
    "/people",
    "/workspaces",
    "/workspaces/ws_1/environments/env_1",
    "/device",
    "/app",
    "/v1x",
  ]) {
    it(`${path} is the app's one document`, () => {
      const reply = open(path);

      expect(reply?.status).toBe(200);
      expect(reply?.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(reply?.body?.startsWith("<!doctype html>")).toBe(true);
      expect(reply?.body).toContain('<div id="app"></div>');
    });
  }

  it("names the built files, and nothing of the dashboard's", () => {
    const body = open("/")?.body ?? "";

    expect(body).toContain(
      '<script type="module" src="/assets/admin.js"></script>',
    );
    expect(body).toContain(
      '<link rel="stylesheet" href="/assets/admin.css" />',
    );
    expect(body).not.toContain("/assets/main.js");
    expect(body).not.toContain("/assets/main.css");
    expect(body.match(/<script/g)).toHaveLength(1);
    expect(body).toContain('<link rel="icon" href="data:image/svg+xml,');
    expect(body).toContain(
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&amp;family=Geist+Mono',
    );
    expect(body).toContain("<title>Control plane · Durablehooks</title>");
    expect(body).toContain(
      '<meta name="robots" content="noindex, nofollow" />',
    );
  });

  it("is sent never to be stored, indexed, framed or sniffed", () => {
    const headers = open("/log")?.headers ?? {};

    expect(headers["cache-control"]).toBe("no-store");
    expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["referrer-policy"]).toBe("no-referrer");
    expect(headers["content-security-policy"]).toBe(
      AdminShell.contentSecurityPolicy,
    );
  });

  it("lets the page load, run and connect to nothing but its own origin, and its font", () => {
    const policy = AdminShell.contentSecurityPolicy.split("; ");

    for (const directive of [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self' https://fonts.googleapis.com",
      "font-src https://fonts.gstatic.com",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'",
    ]) {
      expect(policy).toContain(directive);
    }
    // No inline script or stylesheet, and nothing to reach elsewhere: in
    // particular not the devtools' server, which the dashboard may reach
    // in development.
    expect(AdminShell.contentSecurityPolicy).not.toContain("'unsafe-inline' ");
    expect(AdminShell.contentSecurityPolicy).not.toContain("unsafe-eval");
    expect(AdminShell.contentSecurityPolicy).not.toContain("127.0.0.1");
    expect(AdminShell.contentSecurityPolicy).not.toContain("script-src-attr");
    expect(
      policy.filter((directive) => directive.includes("unsafe-inline")),
    ).toEqual(["style-src-attr 'unsafe-inline'"]);
  });

  it("leaves the API, sign-in and the built files to what serves them", () => {
    for (const path of [
      "/v1",
      "/v1/operator",
      "/v1/no-such-path",
      "/api/auth",
      "/api/auth/get-session",
      "/api/auth/sign-up/email",
      "/assets",
      "/assets/admin.js",
      "/assets/missing.js",
    ]) {
      expect(open(path)).toBeNull();
    }
  });

  it("answers only to reading", () => {
    expect(open("/log", "POST")).toBeNull();
    expect(open("/log", "DELETE")).toBeNull();
    expect(open("/log", "HEAD")?.status).toBe(200);
    expect(open("/log", "HEAD")?.body).toBeNull();
  });
});
