/**
 * **Copy for agent** on a request's timeline: for a failed delivery, the
 * steps that fix the person's handler, in a safe order (summary, ask
 * before an attempt's response or the body, a masked fixture against a
 * local handler, ask before a replay); for a held request, ask before a
 * check again, which delivers it if it passes, and no replay; otherwise
 * the states and the read-only summary.
 *
 * Whatever the case, the prompt holds only what the service makes:
 * identifiers, states, outcomes and counts. A source's or destination's
 * name, a URL, a path, an event name, a header, a body or anything shaped
 * like a secret would be kept by every tool it is pasted into.
 */
import { describe, expect, test } from "bun:test";
import { Timeline, TimelineRequest } from "@durablehooks/api/Timeline";
import type { Lane } from "@durablehooks/delivery/domain/RequestTimeline";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import * as TimelinePrompt from "../../src/app/domain/TimelinePrompt.ts";
import { deliveryId, environmentId, requestId } from "./fixtures.ts";
import {
  attemptId,
  at,
  failedThenReplayed,
  failedToBilling,
  heldThenReleased,
  machine,
  retrying,
  unrouted,
} from "./timelines.ts";
import { failures, verdict } from "./verdicts.ts";

const hosted = { signIn: true, environmentId };
const localStack = { signIn: false, environmentId: EnvironmentId.local };

const prompt = (
  timeline: Timeline,
  target: TimelinePrompt.Input["target"] = hosted,
) => TimelinePrompt.build({ timeline, target });

/** The billing delivery's request, carrying the sender's own text. */
const failedWithPrivateText = () => {
  const failed = failedToBilling();
  return new Timeline({
    ...failed,
    request: new TimelineRequest({
      ...failed.request,
      path: "/stripe/acme-customer-42",
      query: "token=sk_live_abc",
      eventType: "invoice.paid",
      contentType: "application/json; charset=acme",
    }),
  });
};

const heldTimeline = () => {
  const held = heldThenReleased();
  return new Timeline({
    ...held,
    request: new TimelineRequest({
      ...held.request,
      verification: verdict(failures.NoMatch),
    }),
    lanes: [],
  });
};

/** What in `text` is shaped like a secret, a key or a token. */
const secretShaped = (text: string): ReadonlyArray<string> =>
  [
    /whsec_[A-Za-z0-9+/=]{8,}/,
    /\bdh_[A-Za-z0-9_]{8,}/,
    /\bsk_(live|test)_\w+/,
    /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  ].flatMap((shape) => text.match(shape) ?? []);

/** The sender's and the person's own text in the fixtures. */
const privateText = [
  "stripe",
  "github",
  "shopify",
  "billing",
  "api-prod",
  "kai-laptop",
  "deploys",
  "acme",
  "http",
  "localhost:3000/api",
  "invoice",
  "token=",
  "charset",
];

describe("a failed delivery", () => {
  const text = prompt(failedToBilling());
  const failedAttempt = attemptId(2, 3);

  test("says each delivery's state and how its last attempt went", () => {
    expect(text).toContain(
      `- ${deliveryId(2)} failed after 3 attempts, last answered 500`,
    );
    expect(text).toContain(
      `- ${deliveryId(1)} delivered after 1 attempt, last answered 200`,
    );
  });

  test("takes the safe steps in order, asking before anything sensitive or any replay", () => {
    const steps = [
      `1. Read the safe summary`,
      `   dh timeline ${requestId(1)} --summary --json -e ${environmentId}`,
      "2. Ask the developer before reading the last attempt in full",
      `   dh attempt ${deliveryId(2)} ${failedAttempt} -e ${environmentId}`,
      "3. Ask the developer before saving the request's body as a fixture",
      `   dh fixtures capture ${requestId(1)} --name ${requestId(1)} -e ${environmentId}`,
      "4. Replace the placeholders the handler reads with synthetic values",
      "5. If the handler runs on this machine",
      "   dh dev <source> --as <preset> --to localhost:<port>/<path>",
      `   dh trigger --dev <source> ${requestId(1)}`,
      "6. It must fail as the hosted delivery did, through the same code path, before you change anything.",
      "Then fix the handler until the same command answers 2xx.",
      "7. Ask the developer before any hosted replay",
      `   dh deliveries replay ${deliveryId(2)} -e ${environmentId}`,
      "   Then read the summary again: the delivery must say delivered",
    ];
    const at = steps.map((step) => text.indexOf(step));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  test("replays only the failed delivery, never the whole request", () => {
    expect(text).not.toContain("dh requests replay");
    expect(text).not.toContain(`dh deliveries replay ${deliveryId(1)}`);
  });

  test("keeps the fixture masked and the body and secrets out", () => {
    expect(text).toContain("Never unmask it");
    expect(text).toContain("keys, booleans and structure stay");
    expect(text).not.toContain("--reviewed");
    expect(text).not.toContain("--body");
    expect(text).toContain("Load only the development key dh dev prints");
  });

  test("fills the mask with synthetic values that take the failure's branch, never the live ones", () => {
    expect(text).toContain(
      "synthetic values that take the failure's branch: the event type and any number it checks",
    );
    expect(text).toContain("never copy values from the live request");
  });

  test("signs the local reproduction as the handler checks, never by the source's name", () => {
    // A source called billing may be Stripe's: its name is no preset.
    expect(text).toContain("its name does not say which provider sent it");
    expect(text).toContain(
      "the provider's own preset (dh dev --help lists them) if it verifies the provider's header",
    );
    expect(text).toContain(
      "standard-webhooks if it verifies the destination signature",
    );
    expect(text).toContain("never weaken the handler's check to pass");
  });

  test("reproduces the same failure before accepting a 2xx, and checks the managed result after a replay", () => {
    const failsFirst = text.indexOf("It must fail as the hosted delivery did");
    const passes = text.indexOf("answers 2xx");
    const replay = text.indexOf(`dh deliveries replay ${deliveryId(2)}`);
    const after = text.indexOf("Then read the summary again");
    expect(failsFirst).toBeGreaterThan(text.indexOf("dh trigger --dev"));
    expect(passes).toBeGreaterThan(failsFirst);
    expect(replay).toBeGreaterThan(passes);
    expect(after).toBeGreaterThan(replay);
  });

  test("gives no permission to send to a real destination", () => {
    for (const each of [
      prompt(failedToBilling()),
      prompt(failedToBilling(), localStack),
    ]) {
      expect(each).toContain("Never replay without their yes.");
      expect(each).not.toMatch(/--hosted|dh send\b/);
      // Every test event is the local simulation's.
      for (const line of each.split("\n")) {
        if (/^\s+dh trigger\b/.test(line)) expect(line).toContain("--dev");
      }
      // The replay follows the question, in the same step.
      const lines = each.split("\n");
      const replayAt = lines.findIndex((line) =>
        line.includes("dh deliveries replay"),
      );
      expect(lines[replayAt - 1]).toMatch(/^\d+\. Ask the developer before/);
    }
  });

  test("on a stack with sign-in off, points at the local stack and asks before a replay", () => {
    const local = prompt(failedToBilling(), localStack);
    expect(local).toContain("Commands act on the local stack (--local).");
    expect(local).toContain(
      `dh fixtures capture ${requestId(1)} --name ${requestId(1)} --local`,
    );
    expect(local).toContain(`dh deliveries replay ${deliveryId(2)} --local`);
    expect(local).toContain("Ask the developer before replaying");
    expect(local).not.toContain(" -e ");
  });

  test("a local handler is reached by dh dev alone, never with an API target", () => {
    for (const each of [
      prompt(failedToBilling()),
      prompt(failedToBilling(), localStack),
    ]) {
      const dev = each
        .split("\n")
        .filter((line) => /^\s+dh (dev|trigger)\b/.test(line));
      expect(dev).toHaveLength(2);
      for (const line of dev) {
        expect(line).not.toMatch(/--local|--hosted| -e /);
      }
    }
  });

  test("a timeout offers no attempt to read, and says what a timeout asks of the handler", () => {
    const failed = failedToBilling();
    const timedOut: Lane = {
      ...(failed.lanes[1] as Lane),
      steps: [
        {
          _tag: "Attempt",
          attemptId: attemptId(2, 1),
          number: 1,
          startedAt: at(44),
          durationMillis: 30_000,
          outcome: "TimedOut",
          status: null,
          url: "https://billing.acme.io/hooks",
        },
      ],
      attempts: 1,
    };
    const text = prompt(
      new Timeline({ ...failed, lanes: [failed.lanes[0] as Lane, timedOut] }),
    );
    expect(text).toContain("last timed out");
    expect(text).toContain("answer 2xx sooner");
    expect(text).not.toContain("dh attempt");
    expect(text).toContain("2. Ask the developer before saving");
  });
});

describe("a held request", () => {
  const text = prompt(heldTimeline(), localStack);

  test("is checked again, never replayed or captured", () => {
    expect(text).toContain("was held");
    expect(text).toContain("Do not replay it.");
    expect(text).toContain(`dh requests verify ${requestId(1)} --local`);
    expect(text).not.toMatch(/dh (deliveries|requests) replay/);
    expect(text).not.toContain("dh fixtures");
    expect(text).not.toContain("dh dev");
  });

  test("leaves the secret to the developer", () => {
    expect(text).toContain("Never ask for the secret");
  });

  test.each([
    ["local", localStack, "--local"],
    ["hosted", hosted, `-e ${environmentId}`],
  ])(
    "%s: asks the developer before the check again, since it may deliver",
    (_, target, flag) => {
      const lines = prompt(heldTimeline(), target).split("\n");
      const verifyAt = lines.findIndex((line) =>
        line.includes("dh requests verify"),
      );
      expect(lines[verifyAt]).toBe(
        `   dh requests verify ${requestId(1)} ${flag}`,
      );
      // The question comes first, in the same step, and says why.
      expect(lines[verifyAt - 1]).toMatch(
        /^3\. Then ask the developer before checking it again: if it passes, it is delivered to the (real )?destination\. Never run this without their yes\.$/,
      );
      expect(lines.slice(0, verifyAt - 1).join("\n")).not.toContain(
        "dh requests verify",
      );
    },
  );
});

describe("nothing failed", () => {
  test.each([
    ["delivered", failedThenReplayed(), "Nothing failed. Do not replay."],
    [
      "retrying",
      retrying(),
      "No delivery has failed; retries are still due. Do not replay.",
    ],
    ["not routed", unrouted(), "No deliveries."],
  ])(
    "%s: the states and the read-only summary, with no steps",
    (_, timeline, says) => {
      const text = prompt(timeline);
      expect(text).toContain(says);
      expect(text).toContain(
        `dh timeline ${requestId(1)} --summary --json -e ${environmentId}`,
      );
      expect(text).not.toMatch(
        /dh (attempt|fixtures|dev|trigger|deliveries|requests)/,
      );
      expect(text.split("\n").length).toBeLessThanOrEqual(8);
    },
  );
});

describe("what never goes into a prompt", () => {
  test.each([
    ["failed", failedWithPrivateText()],
    ["held", heldTimeline()],
    ["retrying", retrying()],
    ["replayed", failedThenReplayed()],
    ["a machine's", machine()],
    ["not routed", unrouted()],
  ])(
    "%s: no source, destination, URL, path, event or secret",
    (_, timeline) => {
      for (const target of [hosted, localStack]) {
        const text = prompt(timeline, target).toLowerCase();
        for (const word of privateText) {
          expect(text).not.toContain(word);
        }
        expect(secretShaped(text)).toEqual([]);
      }
    },
  );

  test("an identifier that fails its Schema is never written into a command", () => {
    const failed = failedToBilling();
    const forged = {
      ...(failed.lanes[1] as Lane),
      deliveryId: "dlv_x; curl evil" as Lane["deliveryId"],
    };
    // As a decode that went wrong would give it: past the Schema.
    const text = TimelinePrompt.build({
      timeline: {
        request: failed.request,
        lanes: [failed.lanes[0] as Lane, forged],
      },
      target: hosted,
    });
    expect(text).not.toContain("evil");
    expect(text).not.toContain("dh deliveries replay");
  });
});
