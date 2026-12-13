/**
 * What product analytics may say: the pages, the scrubbing every event
 * goes through last, and which entries of Effect UI's message log are
 * reported, as what. None of it needs the SDK.
 */
import { describe, expect, test } from "bun:test";
import { outgoing } from "../../src/app/domain/Analytics.ts";
import type { MessageLog } from "@effect/ui";
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  isNewPage,
  pageOf,
  pathOfPage,
  patternOfPath,
  sanitize,
  scrubAddress,
  scrubPath,
  scrubText,
} from "../../src/app/domain/Analytics.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { errorOf, makeReader } from "../../src/app/services/AnalyticsLog.ts";
import { environmentId } from "./fixtures.ts";

describe("a page", () => {
  test("is the route's name and pattern, never its search", () => {
    expect(
      pageOf(AppRoute.Device({ search: { user_code: "ABCD-EFGH" } })),
    ).toEqual({ route: "Device", pattern: "/device" });
    expect(
      pageOf(
        AppRoute.Requests({
          params: { environmentId },
          search: { source: "stripe" },
        }),
      ),
    ).toEqual({ route: "Requests", pattern: "/env/:environmentId/requests" });
  });

  test("changes with the path, not the search", () => {
    const overview = AppRoute.Overview({ params: { environmentId } });
    expect(
      isNewPage(
        overview,
        AppRoute.Overview({
          params: { environmentId },
          search: { window: "7d" },
        }),
      ),
    ).toBe(false);
    expect(
      isNewPage(overview, AppRoute.Connections({ params: { environmentId } })),
    ).toBe(true);
  });
});

describe("scrubbing", () => {
  test("cuts every address at its query or fragment", () => {
    expect(
      scrubText(
        "GET https://dash.test/v1/environments/env_1/requests?source=stripe#top failed",
      ),
    ).toBe("GET https://dash.test/v1/environments/env_1/requests failed");
    expect(scrubText("at /app/device?user_code=ABCD-EFGH")).toBe(
      "at /app/device",
    );
  });

  test("replaces anything shaped like an API key", () => {
    expect(scrubText("refused dh_live_abc123XYZ")).toBe(
      "refused dh_[redacted]",
    );
  });

  test("keeps a message short", () => {
    expect(scrubText("x".repeat(2000)).length).toBeLessThanOrEqual(501);
  });

  test("leaves no key in an instance's path", () => {
    expect(scrubPath("/App/DevicePage[device:ABCD-EFGH]/Child[]")).toBe(
      "/App/DevicePage[]/Child[]",
    );
  });
});

describe("a page's path", () => {
  test("is the base and the route's pattern", () => {
    expect(pathOfPage(pageOf(AppRoute.Home()))).toBe("/app");
    expect(
      pathOfPage(pageOf(AppRoute.Requests({ params: { environmentId } }))),
    ).toBe("/app/env/:environmentId/requests");
  });
});

describe("an address of the dashboard's", () => {
  test("leaves as its route's pattern, absolute or a path alone", () => {
    expect(
      scrubAddress(
        `https://dash.test/app/env/${environmentId}/sources/stripe-prod`,
      ),
    ).toBe("https://dash.test/app/env/:environmentId/sources/:source");
    expect(scrubAddress("/app/invitations/inv_8fK2xQ0vZ1?email=a@b.test")).toBe(
      "/app/invitations/:invitationId",
    );
    expect(scrubAddress("https://dash.test/app?x=1")).toBe(
      "https://dash.test/app",
    );
    expect(scrubAddress("/app/sign-in/confirm")).toBe("/app/sign-in/confirm");
  });

  test("is left as it is when it is a pattern already", () => {
    expect(scrubAddress("https://dash.test/app/env/:environmentId")).toBe(
      "https://dash.test/app/env/:environmentId",
    );
    expect(patternOfPath("/app/invitations/:invitationId")).toBe(
      "/app/invitations/:invitationId",
    );
    expect(patternOfPath("/app/*")).toBe("/app/*");
  });

  test("names nothing of a path no route has", () => {
    expect(scrubAddress("https://dash.test/app/whatever/was/typed")).toBe(
      "https://dash.test/app/*",
    );
    expect(patternOfPath("/app/env/not-an-id/requests")).toBe("/app/*");
  });

  test("leaves any other address its path, and other text alone", () => {
    expect(scrubAddress("https://elsewhere.test/a/b?token=secret#x")).toBe(
      "https://elsewhere.test/a/b",
    );
    expect(scrubAddress("/env/:environmentId")).toBe("/env/:environmentId");
    expect(scrubAddress("/App/DevicePage[]")).toBe("/App/DevicePage[]");
    expect(scrubAddress("SucceededIssueKey")).toBe("SucceededIssueKey");
  });
});

describe("every event, last", () => {
  test("leaves out the page's title, which may be a name or an identifier", () => {
    const event = sanitize({
      event: "$pageview",
      properties: { title: "stripe-prod · Durablehooks", route: "Source" },
    });

    expect(event.properties as Record<string, unknown>).toEqual({
      route: "Source",
    });
  });

  test("leaves no identifier or name of a path in what the SDK adds", () => {
    const event = sanitize({
      event: "$pageview",
      properties: {
        $current_url: `https://dash.test/app/env/${environmentId}/sources/stripe-prod`,
        $pathname: `/app/env/${environmentId}/sources/stripe-prod`,
        $prev_pageview_pathname: "/app/invitations/inv_8fK2xQ0vZ1",
        route_pattern: "/env/:environmentId/sources/:source",
      },
    });

    expect(event.properties).toEqual({
      $current_url: "https://dash.test/app/env/:environmentId/sources/:source",
      $pathname: "/app/env/:environmentId/sources/:source",
      $prev_pageview_pathname: "/app/invitations/:invitationId",
      route_pattern: "/env/:environmentId/sources/:source",
    });
  });

  test("leaves no query or fragment in any address it carries", () => {
    const event = sanitize({
      event: "$pageview",
      properties: {
        $current_url: "https://dash.test/app/device?user_code=ABCD-EFGH",
        $referrer: "https://elsewhere.test/a?token=secret#x",
        $pathname: "/app/device",
        route: "Device",
        count: 3,
      },
      $set: { $current_url: "https://dash.test/app?x=1" },
      $set_once: { $initial_current_url: "https://dash.test/app#frag" },
    });

    expect(event.properties).toEqual({
      $current_url: "https://dash.test/app/device",
      $referrer: "https://elsewhere.test/a",
      $pathname: "/app/device",
      route: "Device",
      count: 3,
    });
    expect(event.$set).toEqual({ $current_url: "https://dash.test/app" });
    expect(event.$set_once).toEqual({
      $initial_current_url: "https://dash.test/app",
    });
  });

  test("scrubs an exception's message, and sends none that quotes what was read", () => {
    const event = sanitize({
      event: "$exception",
      properties: {
        $exception_list: [
          { type: "Error", value: "fetch https://dash.test/v1/x?y=1 failed" },
          { type: "SchemaError", value: 'Expected string, got {"body":"…"}' },
          {
            type: "SyntaxError",
            value: 'Unexpected token h, "hello body" is not valid JSON',
          },
        ],
      },
    });

    expect(event.properties?.["$exception_list"]).toEqual([
      { type: "Error", value: "fetch https://dash.test/v1/x failed" },
      { type: "SchemaError", value: "SchemaError (its message is not sent)" },
      { type: "SyntaxError", value: "SyntaxError (its message is not sent)" },
    ]);
  });
});

describe("an address in the address bar", () => {
  // Signing up, confirming by code and resetting a password keep the
  // address in the search, so a reload keeps the step (`routes.ts`). It is
  // a person's own address, and never leaves in an event.
  const canary = "canary.9a0c+confirm@example.test";
  const encoded = encodeURIComponent(canary);

  test("leaves no page's route or pattern with the address", () => {
    for (const route of [
      AppRoute.SignUp({ search: { email: canary } }),
      AppRoute.ConfirmEmail({ search: { email: canary } }),
      AppRoute.ResetPassword({ search: { email: canary } }),
    ]) {
      const page = pageOf(route);
      expect(JSON.stringify([page, pathOfPage(page)])).not.toContain("canary");
    }
    expect(
      pageOf(AppRoute.ConfirmEmail({ search: { email: canary } })),
    ).toEqual({ route: "ConfirmEmail", pattern: "/sign-in/confirm" });
  });

  test("leaves no event, error or defect with the address", () => {
    const event = sanitize({
      event: "$pageview",
      properties: {
        $current_url: `https://dash.test/app/sign-in/confirm?email=${encoded}`,
        $pathname: "/app/sign-in/confirm",
        $referrer: `https://dash.test/app/sign-up?email=${canary}`,
        $prev_pageview_pathname: `/app/sign-in/reset-password?email=${encoded}`,
        $exception_list: [
          {
            type: "Error",
            value: `GET https://dash.test/app/sign-in/confirm?email=${encoded} failed`,
          },
        ],
      },
      $set: { $current_url: `https://dash.test/app/sign-up?email=${encoded}` },
      $set_once: {
        $initial_current_url: `https://dash.test/app/sign-in/confirm?email=${canary}#code`,
      },
    });

    expect(event.properties?.["$current_url"]).toBe(
      "https://dash.test/app/sign-in/confirm",
    );
    expect(event.properties?.["$referrer"]).toBe(
      "https://dash.test/app/sign-up",
    );
    const sent = JSON.stringify(event);
    expect(sent).not.toContain("canary");
    expect(sent).not.toContain("example.test");

    // An Error's message and stack are not enumerable, so serialising the
    // whole error says nothing: each is read as it would be sent.
    for (const address of [canary, encoded]) {
      const original = new Error(
        `fetch /app/sign-in/confirm?email=${address} failed`,
      );
      original.stack = [
        `Error: fetch /app/sign-in/confirm?email=${address} failed`,
        `    at confirm (https://dash.test/app/sign-in/confirm?email=${address})`,
      ].join("\n");

      const error = errorOf(original);

      expect(error.name).toBe("Error");
      expect(error.message).toBe("fetch /app/sign-in/confirm failed");
      expect(error.stack).toEndWith(
        "    at confirm (https://dash.test/app/sign-in/confirm)",
      );
      for (const field of [error.name, error.message, error.stack]) {
        expect(field).not.toContain("canary");
        expect(field).not.toContain("example.test");
      }
    }
  });
});

describe("an error, as it is sent", () => {
  test("keeps its type and frames, and scrubs its message", () => {
    const original = new Error("GET /v1/requests?source=a failed");
    original.stack = [
      "Error: GET /v1/requests?source=a failed",
      "    at view (https://dash.test/assets/main.js:1:2)",
    ].join("\n");

    const error = errorOf(original);

    expect(error.message).toBe("GET /v1/requests failed");
    expect(error.stack).toBe(
      "    at view (https://dash.test/assets/main.js:1:2)",
    );
  });

  test("names a tagged error by its tag", () => {
    class Tagged extends Error {
      readonly _tag = "Boom";
    }
    expect(errorOf(new Tagged("no")).name).toBe("Boom");
  });

  test("says nothing of a defect that is not an Error but its kind", () => {
    const error = errorOf({ body: "a webhook's body" });
    expect(error.message).toBe("A defect that is not an Error (object)");
    expect(JSON.stringify(error)).not.toContain("webhook");
  });
});

/** Just enough of an entry for the reader, which reads no more. */
const entry = (fields: Record<string, unknown>) =>
  ({
    seq: 1,
    at: 0,
    session: "s",
    path: "/App/EnvironmentPage[env_1]/KeysSection[]",
    instance: 1,
    ...fields,
  }) as unknown as MessageLog.Entry;

const issued = { seq: 1, index: 0 };

describe("the message log, read", () => {
  test("reports a Command run by its name and the tag it ended with", () => {
    const read = makeReader();
    expect(
      read(
        entry({
          _tag: "Update",
          source: {
            _tag: "Command",
            name: "keys/IssueKey",
            issued,
            spanId: undefined,
            traceId: undefined,
          },
          message: { _tag: "SucceededIssueKey", secret: "dh_live_secret" },
        }),
      ),
    ).toEqual([
      {
        _tag: "CommandRan",
        command: "keys/IssueKey",
        outcome: "ended",
        result: "SucceededIssueKey",
      },
    ]);
  });

  test("reports a silent run, and one interrupted, once each", () => {
    const read = makeReader();
    const ended = { name: "session/SignOut", issued };
    expect(
      read(entry({ _tag: "CommandEnded", ...ended, silent: true })),
    ).toEqual([
      {
        _tag: "CommandRan",
        command: "session/SignOut",
        outcome: "ended",
        result: "silent",
      },
    ]);
    // A run that sent a message was reported with its message.
    expect(
      read(entry({ _tag: "CommandEnded", ...ended, silent: false })),
    ).toEqual([]);
    expect(
      read(entry({ _tag: "CommandInterrupted", ...ended, reason: "unmount" })),
    ).toEqual([
      {
        _tag: "CommandRan",
        command: "session/SignOut",
        outcome: "interrupted",
        result: "unmount",
      },
    ]);
  });

  test("leaves out the Commands it is told to ignore", () => {
    const read = makeReader();
    for (const name of [
      "environment/ReadAgain",
      "@effect/ui/Router/Push",
      "analytics/RecordPage",
    ]) {
      expect(
        read(entry({ _tag: "CommandEnded", name, issued, silent: true })),
      ).toEqual([]);
    }
  });

  test("reports a Command that died, and its defect, once", () => {
    const read = makeReader();
    const cause = Cause.die(new Error("boom"));
    const failed = entry({
      _tag: "Failed",
      in: "command",
      name: "keys/RevokeKey",
      cause,
      props: { secret: "never sent" },
    });

    const reports = read(failed);

    expect(reports.map((report) => report._tag)).toEqual([
      "CommandRan",
      "Defect",
    ]);
    const defect = reports[1];
    expect(defect?._tag === "Defect" && defect.where).toEqual({
      component: "KeysSection",
      in: "command",
      path: "/App/EnvironmentPage[]/KeysSection[]",
    });
    expect(defect?._tag === "Defect" && defect.error.message).toBe("boom");
    // The same Cause again is not reported again.
    expect(read(failed).map((report) => report._tag)).toEqual(["CommandRan"]);
  });

  test("reports a query whose fetch died, not one that failed as expected", () => {
    const read = makeReader();
    expect(
      read(
        entry({
          _tag: "QueryChanged",
          name: "keys",
          result: AsyncResult.failure(Cause.fail({ reason: "unauthorized" })),
        }),
      ),
    ).toEqual([]);

    const died = read(
      entry({
        _tag: "QueryChanged",
        name: "keys",
        result: AsyncResult.failure(Cause.die(new TypeError("undefined"))),
      }),
    );
    expect(died).toHaveLength(1);
    expect(died[0]?._tag === "Defect" && died[0].where.in).toBe("query keys");
    expect(died[0]?._tag === "Defect" && died[0].error.name).toBe("TypeError");
  });

  test("reports nothing else", () => {
    const read = makeReader();
    expect(read(entry({ _tag: "Mounted", props: {}, model: {} }))).toEqual([]);
    expect(
      read(
        entry({
          _tag: "Update",
          source: { _tag: "DomEvent", name: "click" },
          message: { _tag: "ClickedIssue" },
        }),
      ),
    ).toEqual([]);
  });
});

describe("an address, where the router has set the routes' base", () => {
  test("is read under that base, as a browser's is", () => {
    const before = AppRoute.base();
    AppRoute.setBase("/app");
    try {
      expect(patternOfPath(`/app/env/${environmentId}/requests`)).toBe(
        "/app/env/:environmentId/requests",
      );
      expect(patternOfPath("/app")).toBe("/app");
      expect(patternOfPath("/app/whatever/was/typed")).toBe("/app/*");
    } finally {
      AppRoute.setBase(before);
    }
  });
});

test("the SDK wire allowlist excludes arbitrary additions, URLs and nested data", () => {
  const safe = outgoing({
    uuid: "event-id",
    extra: "private",
    event: "command ran",
    properties: {
      command: "inbox/Claim",
      result: "Kept",
      $current_url: "https://example.com/app?token=private",
      body: "private",
      $exception_list: [{ value: "private" }],
    },
    $set: { email: "private" },
    $set_once: { name: "private" },
  });
  expect(safe.properties).toMatchObject({
    command: "inbox/Claim",
    result: "Kept",
    $process_person_profile: false,
  });
  expect(JSON.stringify(safe)).not.toContain("private");
});
