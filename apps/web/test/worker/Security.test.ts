/**
 * The security headers this origin sends: the one base set, and that every
 * answer the Worker writes itself carries it, refusals and its own 503
 * among them, so no path is left without them.
 */
import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import * as Links from "../../src/site/Links.ts";
import * as AppShell from "../../src/worker/AppShell.ts";
import * as Security from "../../src/worker/Security.ts";
import * as Site from "../../src/worker/Site.ts";
import { unavailable, upgradeRefused } from "../../src/worker/WebWorker.ts";

const site = await Effect.runPromise(Site.render(Links.defaults));
const shell = AppShell.make();

const carriesBase = (headers: Readonly<Record<string, string>>) => {
  for (const [name, value] of Object.entries(Security.base)) {
    expect(headers[name]).toBe(value);
  }
};

describe("the base set", () => {
  it("is nosniff, HSTS, the referrer, the opener and no devices", () => {
    expect(Security.base).toEqual({
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      "strict-transport-security": "max-age=31536000",
      "cross-origin-opener-policy": "same-origin",
      "permissions-policy":
        "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    });
  });

  it("is sent with a document, with its policy, and never framed", () => {
    const headers = Security.forDocument("default-src 'none'");

    carriesBase(headers);
    expect(headers["content-security-policy"]).toBe("default-src 'none'");
    expect(headers["x-frame-options"]).toBe("DENY");
  });
});

describe("every answer the Worker writes", () => {
  it("carries the base set", () => {
    const replies = [
      site.respond({ method: "GET", path: "/" }),
      site.respond({ method: "GET", path: "/docs" }),
      site.respond({ method: "GET", path: "/nope" }),
      site.respond({ method: "GET", path: "/pricing/" }),
      site.respond({ method: "GET", path: "/assets/missing.js" }),
      site.respond({ method: "POST", path: "/" }),
      shell.respond({ method: "GET", path: "/app" }),
      shell.respond({ method: "POST", path: "/app" }),
      unavailable,
      upgradeRefused,
    ];
    for (const reply of replies) {
      expect(reply).not.toBeNull();
      carriesBase(reply?.headers ?? {});
    }
  });

  it("refuses a method under /app as the site does", () => {
    const reply = shell.respond({ method: "DELETE", path: "/app/x" });

    expect(reply?.status).toBe(405);
    expect(reply?.headers.allow).toBe("GET, HEAD");
    expect(reply?.headers["cache-control"]).toBe("no-store");
    expect(reply?.body).toBeNull();
  });

  it("says how long to wait when the API cannot be reached", () => {
    expect(unavailable.status).toBe(503);
    // `dh` asks again after a 503 only when it carries `Retry-After`.
    expect(unavailable.headers["retry-after"]).toBe("1");
    expect(unavailable.headers["cache-control"]).toBe("no-store");
    expect(unavailable.body).toBeNull();
  });

  it("refuses a WebSocket on a forwarded path, saying where the relay is", () => {
    expect(upgradeRefused.status).toBe(400);
    expect(upgradeRefused.headers["cache-control"]).toBe("no-store");
    expect(upgradeRefused.body).toContain("the API's own address");
  });
});
