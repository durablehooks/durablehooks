/**
 * What each notice says: its first line, which is also the notification,
 * and its details; that whatever a person chose is escaped, so it cannot
 * mention a channel or make a link; and that a fact not looked up is left
 * out.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime } from "effect";
import { EnvironmentFacts, Facts } from "../src/domain/Facts.ts";
import {
  FirstDelivery,
  FirstRequest,
  MachineLinked,
  OperatorActed,
  OperatorSignedIn,
  SignedUp,
  WorkspaceCreated,
} from "../src/domain/Notice.ts";
import { Context, Section } from "../src/domain/SlackMessage.ts";
import {
  actionWords,
  escape,
  messageOf,
  quoteReason,
  sinceMade,
  when,
} from "../src/domain/Wording.ts";

const at = DateTime.makeUnsafe("2026-11-30T12:04:31.250Z");

const signedUp = (overrides: Partial<SignedUp> = {}) =>
  new SignedUp({
    userId: "usr_1",
    email: "ada@example.com",
    name: "Ada Lovelace",
    admission: "operator",
    at,
    ...overrides,
  });

const workspace = new WorkspaceCreated({
  workspaceId: "org_1",
  name: "Analytical Engines",
  slug: "ws-01jdk3v8q2",
  creatorId: "usr_1",
  creatorEmail: "ada@example.com",
  at,
});

describe("a sign-up", () => {
  test("says who, and how they were let in, then the account and when", () => {
    const message = messageOf(signedUp(), Facts.none);

    expect(message.text).toBe(
      "New sign-up: ada@example.com (Ada Lovelace), an operator's address",
    );
    expect(message.blocks).toEqual([
      new Section({ text: message.text }),
      new Context({
        elements: ["account `usr_1` · 2026-11-30 12:04 UTC"],
      }),
    ]);
  });

  test("says each way in", () => {
    expect(
      (["listed", "added", "invited", "operator", null] as const).map(
        (admission) => messageOf(signedUp({ admission }), Facts.none).text,
      ),
    ).toEqual([
      "New sign-up: ada@example.com (Ada Lovelace), on the deployment's sign-up list",
      "New sign-up: ada@example.com (Ada Lovelace), added by an operator",
      "New sign-up: ada@example.com (Ada Lovelace), invited to a workspace",
      "New sign-up: ada@example.com (Ada Lovelace), an operator's address",
      "New sign-up: ada@example.com (Ada Lovelace)",
    ]);
  });

  test("says a sign-up nothing but open sign-up let in", () => {
    expect(
      messageOf(signedUp({ admission: null, open: true }), Facts.none).text,
    ).toBe("New sign-up: ada@example.com (Ada Lovelace), through open sign-up");
  });

  test("leaves out a name that was not given", () => {
    expect(
      [null, "", "   "].map(
        (name) =>
          messageOf(signedUp({ name, admission: null }), Facts.none).text,
      ),
    ).toEqual([
      "New sign-up: ada@example.com",
      "New sign-up: ada@example.com",
      "New sign-up: ada@example.com",
    ]);
  });

  test("escapes a name that would mention a channel or make a link", () => {
    const message = messageOf(
      signedUp({ name: "<!channel> & <https://evil.example|click>" }),
      Facts.none,
    );

    expect(message.text).not.toContain("<");
    expect(message.text).toContain(
      "(&lt;!channel&gt; &amp; &lt;https://evil.example|click&gt;)",
    );
  });
});

describe("a new workspace", () => {
  test("says its name and who made it, then its identifiers and when", () => {
    const message = messageOf(workspace, Facts.none);

    expect(message.text).toBe(
      "New workspace: Analytical Engines, made by ada@example.com",
    );
    expect(message.blocks[1]).toEqual(
      new Context({
        elements: [
          "workspace `org_1` · slug `ws-01jdk3v8q2` · by account `usr_1` · 2026-11-30 12:04 UTC",
        ],
      }),
    );
  });

  test("says whether it is its creator's first, when that was looked up", () => {
    expect(
      [true, false].map(
        (firstWorkspace) =>
          messageOf(workspace, new Facts({ firstWorkspace })).text,
      ),
    ).toEqual([
      "New workspace: Analytical Engines, made by ada@example.com, their first",
      "New workspace: Analytical Engines, made by ada@example.com, not their first",
    ]);
  });

  test("escapes its name", () => {
    expect(
      messageOf(new WorkspaceCreated({ ...workspace, name: "<b>" }), Facts.none)
        .text,
    ).toBe("New workspace: &lt;b&gt;, made by ada@example.com");
  });
});

test("escape and when", () => {
  expect(escape("a & <b>")).toBe("a &amp; &lt;b&gt;");
  expect(when(at)).toBe("2026-11-30 12:04 UTC");
});

describe("an environment's milestones", () => {
  const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
  const created = DateTime.makeUnsafe("2026-11-30T10:00:00Z");

  const production = (overrides: Partial<EnvironmentFacts> = {}) =>
    new Facts({
      environment: new EnvironmentFacts({
        name: "production",
        slug: "k3v8q2p4m7x9",
        workspaceId: "org_1",
        workspaceName: "Analytical Engines",
        local: false,
        createdAt: created,
        ...overrides,
      }),
    });

  const request = (source: string | null = "stripe") =>
    new FirstRequest({ environmentId, source, at });

  test("a first webhook names the environment and its workspace, and how long it took", () => {
    const message = messageOf(request(), production());

    expect(message.text).toBe(
      "First webhook into production in Analytical Engines, 2 hours after it was made",
    );
    expect(message.blocks[1]).toEqual(
      new Context({
        elements: [
          "environment `env_01JDK3V8Q2Z5X7W9B4N6M0R1TC` · slug `k3v8q2p4m7x9` · workspace `org_1` · source `stripe` · 2026-11-30 12:04 UTC",
        ],
      }),
    );
  });

  test("a webhook whose path named no source says none", () => {
    expect(messageOf(request(null), production()).blocks[1]).toEqual(
      new Context({
        elements: [
          "environment `env_01JDK3V8Q2Z5X7W9B4N6M0R1TC` · slug `k3v8q2p4m7x9` · workspace `org_1` · 2026-11-30 12:04 UTC",
        ],
      }),
    );
  });

  test("a first delivery says who sent it, and never where", () => {
    expect(
      (["dispatch", "listen"] as const).map(
        (via) =>
          messageOf(new FirstDelivery({ environmentId, via, at }), production())
            .text,
      ),
    ).toEqual([
      "First delivery from production in Analytical Engines, sent by the dispatcher, 2 hours after it was made",
      "First delivery from production in Analytical Engines, sent by a machine running dh listen, 2 hours after it was made",
    ]);
  });

  test("a first machine names the environment, and not the machine", () => {
    expect(
      messageOf(new MachineLinked({ environmentId, at }), production()).text,
    ).toBe(
      "First machine linked to production in Analytical Engines, 2 hours after it was made",
    );
  });

  test("a member's local environment is called that, whatever its name", () => {
    expect(messageOf(request(), production({ local: true })).text).toBe(
      "First webhook into a member's local environment in Analytical Engines, 2 hours after it was made",
    );
  });

  test("an environment the directory does not have is named by its identifier alone", () => {
    const message = messageOf(
      new MachineLinked({ environmentId, at }),
      Facts.none,
    );

    expect(message.text).toBe(
      "First machine linked to environment `env_01JDK3V8Q2Z5X7W9B4N6M0R1TC`",
    );
    expect(message.blocks[1]).toEqual(
      new Context({
        elements: [
          "environment `env_01JDK3V8Q2Z5X7W9B4N6M0R1TC` · 2026-11-30 12:04 UTC",
        ],
      }),
    );
  });

  test("a workspace the directory no longer has is left out", () => {
    const { workspaceName: _, ...facts } = production().environment!;
    expect(
      messageOf(
        request(),
        new Facts({ environment: new EnvironmentFacts(facts) }),
      ).text,
    ).toBe("First webhook into production, 2 hours after it was made");
  });

  test("escapes the names a person chose, and the source", () => {
    const message = messageOf(
      request("<!here>"),
      production({ name: "<!channel>", workspaceName: "a & b" }),
    );

    expect(message.text).toBe(
      "First webhook into &lt;!channel&gt; in a &amp; b, 2 hours after it was made",
    );
    expect(JSON.stringify(message.blocks)).not.toContain("<!here>");
    // Escaped, and still there.
    const context = message.blocks.find((block) => block._tag === "Context");
    expect(context?._tag === "Context" ? context.elements : []).toContainEqual(
      expect.stringContaining("source `&lt;!here&gt;`"),
    );
  });

  test("how long after it was made, in the largest whole unit", () => {
    const after = (millis: number) =>
      sinceMade(
        created,
        DateTime.makeUnsafe(DateTime.toEpochMillis(created) + millis),
      );
    const minute = 60_000;
    const hour = 60 * minute;

    expect(
      [
        -5_000,
        0,
        59_999,
        minute,
        59 * minute,
        hour,
        47 * hour,
        48 * hour,
        30 * 24 * hour,
      ].map(after),
    ).toEqual([
      "within a minute of being made",
      "within a minute of being made",
      "within a minute of being made",
      "1 minute after it was made",
      "59 minutes after it was made",
      "1 hour after it was made",
      "47 hours after it was made",
      "2 days after it was made",
      "30 days after it was made",
    ]);
  });
});

describe("an operator's action", () => {
  const acted = (overrides: Partial<OperatorActed> = {}) =>
    new OperatorActed({
      entryId: "opa_1",
      operatorEmail: "operator@example.com",
      action: "environment.suspend",
      target: { kind: "environment", id: "env_1", label: "acme-prod" },
      reason: "runaway destination",
      outcome: "succeeded",
      recorded: true,
      at,
      ...overrides,
    });
  const production = new EnvironmentFacts({
    name: "production",
    slug: "acme-prod",
    workspaceId: "org_1",
    workspaceName: "Acme",
    local: false,
    createdAt: at,
  });
  const logUrl =
    "https://admin.example.com/log?targetKind=environment&targetId=env_1";

  test("says how it ended, what, to what and by whom, then the reason quoted, the details and a link to its history", () => {
    const message = messageOf(
      acted(),
      new Facts({ environment: production, logUrl }),
    );

    expect(message.text).toBe(
      "Operator action succeeded: Suspend an environment (production in Acme), by operator@example.com",
    );
    expect(message.blocks).toEqual([
      new Section({ text: message.text }),
      new Section({ text: ">runaway destination" }),
      new Context({
        elements: [
          [
            "environment `env_1`",
            "slug `acme-prod`",
            "workspace `org_1`",
            "log entry `opa_1`",
            "2026-11-30 12:04 UTC",
            "<https://admin.example.com/log?targetKind=environment&amp;targetId=env_1|Its history in the control plane>",
          ].join(" · "),
        ],
      }),
    ]);
  });

  test("never reads as done when it failed or was interrupted", () => {
    expect(
      (["failed", "interrupted"] as const).map(
        (outcome) => messageOf(acted({ outcome }), Facts.none).text,
      ),
    ).toEqual([
      "Operator action failed: Suspend an environment (environment `acme-prod`), by operator@example.com",
      "Operator action interrupted (it may or may not have taken effect): Suspend an environment (environment `acme-prod`), by operator@example.com",
    ]);
  });

  test("says when its end could not be written to the Log", () => {
    const message = messageOf(acted({ recorded: false }), Facts.none);

    expect(message.blocks.at(-1)).toEqual(
      new Context({
        elements: [
          [
            "environment `env_1`",
            "slug `acme-prod`",
            "log entry `opa_1`",
            "its end could not be written to the Log, which still says it started",
            "2026-11-30 12:04 UTC",
          ].join(" · "),
        ],
      }),
    );
  });

  test("names each kind of target as the directory has it, or as the log named it", () => {
    const cases: ReadonlyArray<
      readonly [OperatorActed["action"], OperatorActed["target"], Facts]
    > = [
      [
        "person.disable",
        { kind: "user", id: "usr_2" },
        new Facts({ personEmail: "grace@example.com" }),
      ],
      ["person.enable", { kind: "user", id: "usr_2" }, Facts.none],
      [
        "sign-up.allow",
        { kind: "sign-up-address", id: "new@example.com" },
        Facts.none,
      ],
      [
        "api-key.revoke",
        { kind: "api-key", id: "key_1" },
        new Facts({ environment: production }),
      ],
      ["api-key.revoke", { kind: "api-key", id: "key_1" }, Facts.none],
      [
        "environment.delete",
        { kind: "environment", id: "env_1", label: "acme-prod" },
        Facts.none,
      ],
      [
        "workspace.rename",
        { kind: "workspace", id: "org_1" },
        new Facts({ workspaceName: "Acme" }),
      ],
      [
        "canary.run",
        { kind: "canary", id: "*", label: "Every scenario" },
        Facts.none,
      ],
      ["canary.run", { kind: "canary", id: "retry" }, Facts.none],
      [
        "slack.channels",
        {
          kind: "slack",
          id: "channels",
          label: "#growth, alerts to #<alerts>",
        },
        Facts.none,
      ],
      ["thing.poke", { kind: "thing", id: "t_1" }, Facts.none],
      ["sign-up.disallow", null, Facts.none],
    ];

    expect(
      cases.map(
        ([action, target, facts]) =>
          messageOf(acted({ action, target, reason: null }), facts).text,
      ),
    ).toEqual([
      "Operator action succeeded: Disable an account (grace@example.com), by operator@example.com",
      "Operator action succeeded: Enable an account (account `usr_2`), by operator@example.com",
      "Operator action succeeded: Allow an address to sign up (new@example.com), by operator@example.com",
      "Operator action succeeded: Revoke an API key (an API key of production in Acme), by operator@example.com",
      "Operator action succeeded: Revoke an API key (API key `key_1`), by operator@example.com",
      "Operator action succeeded: Delete an environment (environment `acme-prod`), by operator@example.com",
      "Operator action succeeded: `workspace.rename` (Acme), by operator@example.com",
      "Operator action succeeded: Run the canary (every scenario), by operator@example.com",
      "Operator action succeeded: Run the canary (scenarios `retry`), by operator@example.com",
      "Operator action succeeded: Choose the Slack channels, by operator@example.com",
      "Operator action succeeded: `thing.poke` (thing `t_1`), by operator@example.com",
      "Operator action succeeded: Stop an address signing up, by operator@example.com",
    ]);
  });

  test("words every action the control plane's Log knows, a sign-in among them", () => {
    expect(Object.keys(actionWords).sort()).toEqual(
      [
        "api-key.revoke",
        "canary.run",
        "environment.delete",
        "environment.resume",
        "environment.suspend",
        "operator.passkey-sign-in",
        "operator.sign-in",
        "person.disable",
        "person.enable",
        "person.end-sessions",
        "secrets-key.reseal",
        "sign-up.allow",
        "sign-up.disallow",
        "sign-up.invite",
        "sign-up.invite-again",
        "slack.channels",
      ].sort(),
    );
  });

  test("escapes what an operator typed or a tenant chose, so it cannot mention anyone", () => {
    const message = messageOf(
      acted({ reason: "<!channel> look & see" }),
      new Facts({
        environment: new EnvironmentFacts({
          name: "<!here>",
          slug: "s",
          workspaceId: "org_1",
          workspaceName: "<@U123>",
          local: false,
          createdAt: at,
        }),
      }),
    );

    expect(message.text).toBe(
      "Operator action succeeded: Suspend an environment (&lt;!here&gt; in &lt;@U123&gt;), by operator@example.com",
    );
    expect(message.blocks[1]).toEqual(
      new Section({ text: ">&lt;!channel&gt; look &amp; see" }),
    );
  });

  test("leaves out a reason that is blank", () => {
    expect(
      messageOf(acted({ reason: "  " }), Facts.none).blocks.map(
        (block) => block._tag,
      ),
    ).toEqual(["Section", "Context"]);
  });
});

describe("a reason", () => {
  test("is quoted line by line, without blank lines", () => {
    expect(quoteReason(" first line\n\n  second line \r\nthird")).toBe(
      ">first line\n>second line\n>third",
    );
  });

  test("is cut short, with an ellipsis", () => {
    const quoted = quoteReason("a".repeat(500));

    expect(quoted).toBe(`>${"a".repeat(299)}…`);
  });
});

describe("a sign-in to the control plane", () => {
  const signIn = (overrides: Partial<OperatorSignedIn> = {}) =>
    new OperatorSignedIn({
      entryId: "opa_2",
      email: "operator@example.com",
      operatorId: "usr_9",
      way: "password",
      outcome: "succeeded",
      recorded: true,
      at,
      ...overrides,
    });

  test("says who, the account, when, and links to their sign-ins", () => {
    const message = messageOf(
      signIn(),
      new Facts({
        logUrl:
          "https://admin.example.com/log?operator=operator%40example.com&action=operator.sign-in",
      }),
    );

    expect(message.text).toBe(
      "Operator signed in to the control plane: operator@example.com",
    );
    expect(message.blocks.at(-1)).toEqual(
      new Context({
        elements: [
          [
            "account `usr_9`",
            "log entry `opa_2`",
            "2026-11-30 12:04 UTC",
            "<https://admin.example.com/log?operator=operator%40example.com&amp;action=operator.sign-in|Their sign-ins in the control plane>",
          ].join(" · "),
        ],
      }),
    );
  });

  test("never reads as signed in when it was refused or interrupted", () => {
    expect(
      (["failed", "interrupted"] as const).map(
        (outcome) =>
          messageOf(signIn({ outcome, operatorId: null }), Facts.none).text,
      ),
    ).toEqual([
      "Failed sign-in to the control plane: operator@example.com",
      "Sign-in to the control plane interrupted (it may or may not have signed in): operator@example.com",
    ]);
  });

  test("says when it was with a passkey", () => {
    expect(messageOf(signIn({ way: "passkey" }), Facts.none).text).toBe(
      "Operator signed in to the control plane with a passkey: operator@example.com",
    );
  });
});
