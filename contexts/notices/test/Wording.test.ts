/**
 * What each notice says: its first line, which is also the notification,
 * and its details; that whatever a person chose is escaped, so it cannot
 * mention a channel or make a link; and that a fact not looked up is left
 * out.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import { Facts } from "../src/domain/Facts.ts";
import { SignedUp, WorkspaceCreated } from "../src/domain/Notice.ts";
import { Context, Section } from "../src/domain/SlackMessage.ts";
import { escape, messageOf, when } from "../src/domain/Wording.ts";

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
