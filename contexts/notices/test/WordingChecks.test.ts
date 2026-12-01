/**
 * What the scheduled checks and the daily digest say: each finding's first
 * line, with the numbers that made it one; since when, when it is said
 * again; what is over; the digest's figures against the day before, never
 * a percentage of nothing, and "no activity" for a day with nothing in it.
 * And that what someone else wrote (a domain, a name, a reason, the
 * canary's sentence) is escaped, and that alerts go to their channel.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime } from "effect";
import { Facts } from "../src/domain/Facts.ts";
import {
  CanaryDown,
  FailureSpike,
  type Found,
  OperatorActionStuck,
  OperatorListUnreadable,
  ReportsNotRecorded,
  SignUpBurst,
  StorageNearLimit,
  VolumeSpike,
} from "../src/domain/Found.ts";
import {
  channelOf,
  Digest,
  type Figure,
  Finding,
  Recovered,
} from "../src/domain/Notice.ts";
import { Context, Section } from "../src/domain/SlackMessage.ts";
import {
  between,
  comparedWith,
  messageOf,
  number,
  percent,
  storage,
} from "../src/domain/Wording.ts";

const at = DateTime.makeUnsafe("2026-12-01T10:10:00Z");
const from = DateTime.makeUnsafe("2026-12-01T09:00:00Z");
const until = DateTime.makeUnsafe("2026-12-01T10:00:00Z");

const said = (
  found: Found,
  facts = Facts.none,
  since: DateTime.Utc | null = null,
) => messageOf(new Finding({ found, since, at }), facts);

/** Every piece of text in a message, joined. */
const allText = (message: ReturnType<typeof messageOf>) =>
  [
    message.text,
    ...message.blocks.map((block) =>
      block._tag === "Section" ? block.text : block.elements.join(" "),
    ),
  ].join("\n");

describe("the helpers", () => {
  test("numbers are grouped, shares never rounded up to all, sizes in units of 1000", () => {
    expect(number(1204)).toBe("1,204");
    expect(percent(999, 1000)).toBe("99.9%");
    expect(percent(9999, 10000)).toBe("99.9%");
    expect(percent(0, 0)).toBe("0%");
    expect(storage(8_412_000_000)).toBe("8.4 GB");
    expect(storage(10_000_000_000)).toBe("10 GB");
  });

  test("a figure against the one before is never a percentage of nothing", () => {
    const before = "the day before";
    const figure = (now: number, then: number): Figure => ({
      now,
      before: then,
    });
    expect(comparedWith(figure(3, 2), before)).toBe("+50.0% on the day before");
    expect(comparedWith(figure(1, 2), before)).toBe("-50.0% on the day before");
    expect(comparedWith(figure(4, 4), before)).toBe(
      "the same as the day before",
    );
    expect(comparedWith(figure(1, 0), before)).toBe("none the day before");
    expect(comparedWith(figure(0, 0), before)).toBe(
      "none the day before either",
    );
  });

  test("a length of time in its largest whole unit", () => {
    expect(between(from, at)).toBe("1 hour");
    expect(between(DateTime.makeUnsafe("2026-12-01T10:09:30Z"), at)).toBe(
      "under a minute",
    );
    expect(between(DateTime.makeUnsafe("2026-11-28T10:00:00Z"), at)).toBe(
      "3 days",
    );
  });
});

describe("findings", () => {
  test("go to the alerts channel, and what is over too", () => {
    expect(
      channelOf(
        new Finding({ found: new OperatorListUnreadable({}), since: null, at }),
      ),
    ).toBe("alerts");
    expect(
      channelOf(
        new Recovered({ check: "canary", key: "canary", since: from, at }),
      ),
    ).toBe("alerts");
  });

  test("a burst of sign-ups names the domain and the hour, escaped", () => {
    const message = said(
      new SignUpBurst({ domain: "<!channel>.com", count: 7, from, until }),
    );
    expect(message.text).toBe(
      "Sign-up burst: 7 sign-ups from &lt;!channel&gt;.com in the hour to 2026-12-01 10:00 UTC",
    );
    expect(allText(message)).not.toContain("<!channel>");
  });

  test("a spike of webhooks says how many times the hour before, or that there were none", () => {
    expect(
      said(
        new VolumeSpike({
          workspaceId: "org_1",
          workspaceName: "Acme",
          requests: 5_400,
          previousRequests: 450,
          from,
          until,
        }),
      ).text,
    ).toBe(
      "Volume spike: Acme received 5,400 webhooks in the hour to 2026-12-01 10:00 UTC, 12.0× the hour before (450)",
    );
    expect(
      said(
        new VolumeSpike({
          workspaceId: null,
          workspaceName: null,
          requests: 1_200,
          previousRequests: 0,
          from,
          until,
        }),
      ).text,
    ).toBe(
      "Volume spike: the environments with no workspace received 1,200 webhooks in the hour to 2026-12-01 10:00 UTC, up from none the hour before",
    );
  });

  test("a workspace the directory no longer has is named by its identifier", () => {
    const message = said(
      new FailureSpike({
        workspaceId: "org_9",
        workspaceName: null,
        attempts: 400,
        failedAttempts: 250,
        from,
        until,
      }),
    );
    expect(message.text).toBe(
      "Failing deliveries in workspace `org_9`: 250 of 400 attempts failed (62.5%) in the hour to 2026-12-01 10:00 UTC",
    );
  });

  test("storage names the environment, its size and its share of the limit, and since when when said again", () => {
    const message = said(
      new StorageNearLimit({
        environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
        name: "production",
        slug: "k3v8q2p4m7x9",
        local: false,
        workspaceId: "org_1",
        workspaceName: "Acme",
        bytes: 8_412_000_000,
        limitBytes: 10_000_000_000,
        readAt: until,
      }),
      Facts.none,
      DateTime.makeUnsafe("2026-11-29T10:10:00Z"),
    );
    expect(message.text).toBe(
      "Storage near the limit: production in Acme holds 8.4 GB, 84.1% of the 10 GB an environment may hold",
    );
    const details = message.blocks.at(-1);
    expect(details).toBeInstanceOf(Context);
    expect((details as Context).elements[0]).toStartWith(
      "still so, first said 2026-11-29 10:10 UTC · environment `env_01JDK3V8Q2Z5X7W9B4N6M0R1TC`",
    );
  });

  test("a member's local environment is never named by its name", () => {
    const message = said(
      new StorageNearLimit({
        environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
        name: "local",
        slug: "k3v8q2p4m7x9",
        local: true,
        workspaceId: "org_1",
        workspaceName: "Acme",
        bytes: 9_000_000_000,
        limitBytes: 10_000_000_000,
        readAt: until,
      }),
    );
    expect(message.text).toStartWith(
      "Storage near the limit: a member's local environment in Acme holds 9 GB",
    );
  });

  test("reports not recorded list their reasons, cut short and escaped, and never what they carried", () => {
    const message = said(
      new ReportsNotRecorded({
        count: 100,
        more: true,
        reasons: [
          { reason: `<b>${"x".repeat(300)}`, count: 99 },
          { reason: "does not decode", count: 1 },
        ],
        environments: 1,
        from,
        until,
      }),
    );
    expect(message.text).toBe(
      "Usage reports not recorded: at least 100 in the hour to 2026-12-01 10:00 UTC, from 1 environment",
    );
    const reasons = message.blocks[1] as Section;
    expect(reasons.text).toStartWith("• &lt;b&gt;xxx");
    expect(reasons.text).toContain("…: 99");
    expect(reasons.text).toEndWith("• does not decode: 1");
  });

  test("an operator's action left unfinished never reads as done, and links to the Log", () => {
    const message = said(
      new OperatorActionStuck({
        entryId: "opa_01JDK",
        operatorEmail: "op@example.com",
        action: "environment.delete",
        startedAt: DateTime.makeUnsafe("2026-12-01T09:41:00Z"),
      }),
      new Facts({
        logUrl:
          "https://admin.example.com/log?operator=op%40example.com&action=environment.delete",
      }),
    );
    expect(message.text).toBe(
      "Operator action left unfinished: Delete an environment, by op@example.com, began 2026-12-01 09:41 UTC and the Log still says it started; whether it took effect is not known",
    );
    expect(allText(message)).toContain(
      "<https://admin.example.com/log?operator=op%40example.com&amp;action=environment.delete|Their actions in the control plane>",
    );
  });

  test("the operators' list that cannot be read says what that stops", () => {
    expect(said(new OperatorListUnreadable({})).text).toBe(
      "The operators' list cannot be read: nobody can use the control plane until it can",
    );
  });

  test("a silent canary says when it last sent and checked, or that it never has", () => {
    expect(
      said(
        new CanaryDown({
          state: "silent",
          lastSentAt: DateTime.makeUnsafe("2026-12-01T09:58:00Z"),
          lastCheckedAt: DateTime.makeUnsafe("2026-12-01T09:59:00Z"),
          message: null,
        }),
      ).text,
    ).toBe(
      "The canary may have stopped: it last sent an event 12 minutes ago and last checked one 11 minutes ago",
    );
    expect(
      said(
        new CanaryDown({
          state: "silent",
          lastSentAt: null,
          lastCheckedAt: null,
          message: null,
        }),
      ).text,
    ).toBe(
      "The canary may have stopped: it has never sent an event and has never checked one",
    );
  });

  test("a canary that cannot be read says why, in the control plane's sentence, escaped", () => {
    const message = said(
      new CanaryDown({
        state: "unreachable",
        lastSentAt: null,
        lastCheckedAt: null,
        message: "The canary could not be reached <now>.",
      }),
    );
    expect(message.text).toBe("The canary cannot be reached");
    expect((message.blocks[1] as Section).text).toBe(
      "The canary could not be reached &lt;now&gt;.",
    );
  });

  test("what is over says since when it was said", () => {
    const message = messageOf(
      new Recovered({
        check: "operators",
        key: "operators",
        since: DateTime.makeUnsafe("2026-12-01T09:20:00Z"),
        at,
      }),
      Facts.none,
    );
    expect(message.text).toBe(
      "The operators' list can be read again (it was first said 50 minutes before)",
    );
  });
});

describe("the daily digest", () => {
  const figure = (now: number, before: number) => ({ now, before });
  const digest = (
    overrides: Partial<ConstructorParameters<typeof Digest>[0]>,
  ) =>
    new Digest({
      from: DateTime.makeUnsafe("2026-11-30T08:00:00Z"),
      until: DateTime.makeUnsafe("2026-12-01T08:00:00Z"),
      signUps: figure(3, 2),
      workspacesCreated: figure(1, 0),
      activeWorkspaces: figure(4, 4),
      requests: figure(1_204, 1_368),
      delivered: figure(1_100, 1_300),
      failed: figure(20, 0),
      attempts: figure(1_180, 1_350),
      busiest: [
        { workspaceId: "org_1", name: "Acme <Inc>", requests: 800 },
        { workspaceId: "org_2", name: null, requests: 300 },
        { workspaceId: null, name: null, requests: 104 },
      ],
      people: 42,
      workspaces: 17,
      environments: 30,
      at: DateTime.makeUnsafe("2026-12-01T08:10:00Z"),
      ...overrides,
    });

  test("goes to the growth channel", () => {
    expect(channelOf(digest({}))).toBe("growth");
  });

  test("gives each figure against the day before, the share that failed, and the busiest", () => {
    const message = messageOf(digest({}), Facts.none);
    expect(message.text).toBe(
      "Daily digest for the 24 hours to 2026-12-01 08:00 UTC: 3 sign-ups, 1 new workspace, 1,204 webhooks received",
    );
    const [title, figures, busiest, details] = message.blocks;
    expect((title as Section).text).toBe(
      "*Daily digest* for the 24 hours to 2026-12-01 08:00 UTC",
    );
    expect((figures as Section).text.split("\n")).toEqual([
      "• Sign-ups: 3 (+50.0% on the day before)",
      "• New workspaces: 1 (none the day before)",
      "• Active workspaces: 4 (the same as the day before)",
      "• Webhooks received: 1,204 (-12.0% on the day before)",
      "• Delivered: 1,100 (-15.4% on the day before)",
      "• Failed: 20 (none the day before), 1.8% of those settled failed",
      "• Attempts: 1,180 (-12.6% on the day before)",
    ]);
    expect((busiest as Section).text.split("\n")).toEqual([
      "*Busiest workspaces*",
      "1. Acme &lt;Inc&gt;: 800 webhooks",
      "2. workspace `org_2`: 300 webhooks",
      "3. the environments with no workspace: 104 webhooks",
    ]);
    expect((details as Context).elements[0]).toStartWith(
      "In all: 42 people, 17 workspaces, 30 environments",
    );
  });

  test("says no share of failures when nothing settled", () => {
    const message = messageOf(
      digest({ delivered: figure(0, 0), failed: figure(0, 3) }),
      Facts.none,
    );
    expect(allText(message)).toContain(
      "• Failed: 0 (-100.0% on the day before)\n",
    );
    expect(allText(message)).not.toContain("of those settled failed");
  });

  test("a quiet day says no activity, not a list of zeros", () => {
    const quiet = digest({
      signUps: figure(0, 2),
      workspacesCreated: figure(0, 0),
      activeWorkspaces: figure(0, 1),
      requests: figure(0, 10),
      delivered: figure(0, 9),
      failed: figure(0, 1),
      attempts: figure(0, 10),
      busiest: [],
    });
    const message = messageOf(quiet, Facts.none);
    expect(message.text).toBe(
      "Daily digest: no activity in the 24 hours to 2026-12-01 08:00 UTC",
    );
    expect(message.blocks).toHaveLength(2);
    expect(allText(message)).not.toContain("Sign-ups");
  });
});
