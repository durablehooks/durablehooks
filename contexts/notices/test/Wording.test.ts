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
  SignedUp,
  WorkspaceCreated,
} from "../src/domain/Notice.ts";
import { Context, Section } from "../src/domain/SlackMessage.ts";
import { escape, messageOf, sinceMade, when } from "../src/domain/Wording.ts";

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
      (["listed", "added", "operator", null] as const).map(
        (admission) => messageOf(signedUp({ admission }), Facts.none).text,
      ),
    ).toEqual([
      "New sign-up: ada@example.com (Ada Lovelace), on the deployment's sign-up list",
      "New sign-up: ada@example.com (Ada Lovelace), added by an operator",
      "New sign-up: ada@example.com (Ada Lovelace), an operator's address",
      "New sign-up: ada@example.com (Ada Lovelace)",
    ]);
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
