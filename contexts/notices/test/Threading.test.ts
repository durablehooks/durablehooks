/**
 * Which notices are threaded, and how (`threadingOf`): a sign-up starts a
 * person's thread, their workspace replies in it and starts the
 * workspace's, an environment's milestones reply in the workspace's when
 * its workspace is known; a finding starts one when new and replies in it,
 * broadcast, when said again; its end replies, broadcast, and closes it; a
 * new error starts one per error it lists, and a roll-up replies in the
 * one it names; the rest are messages of their own.
 *
 * And the first message with its notes (`withNotes`): each a quiet line,
 * the last few, after a count of any earlier; the notification's text
 * unchanged.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime } from "effect";
import { ErrorGroup } from "../src/domain/ErrorGroups.ts";
import { ErrorSample } from "../src/domain/ErrorTrace.ts";
import { EnvironmentFacts, Facts } from "../src/domain/Facts.ts";
import {
  OperatorListUnreadable,
  StorageNearLimit,
} from "../src/domain/Found.ts";
import {
  DeployEnded,
  DeployStarted,
  Digest,
  ErrorsRolledUp,
  Finding,
  FirstDelivery,
  FirstRequest,
  MachineLinked,
  NewErrors,
  OperatorActed,
  Recovered,
  SignedUp,
  WorkspaceCreated,
} from "../src/domain/Notice.ts";
import { Context, Section, SlackMessage } from "../src/domain/SlackMessage.ts";
import { threadingOf } from "../src/domain/Threading.ts";
import { noteOf, notesShown, withNotes } from "../src/domain/Wording.ts";

const at = DateTime.makeUnsafe("2026-12-01T10:10:00Z");
const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

const environment = (local = false) =>
  new Facts({
    environment: new EnvironmentFacts({
      name: "production",
      slug: "k3v8q2p4m7x9",
      workspaceId: "org_1",
      workspaceName: "Acme <Labs>",
      local,
      createdAt: DateTime.makeUnsafe("2026-12-01T08:10:00Z"),
    }),
  });

const alone = {
  replyTo: null,
  anchors: [],
  broadcast: false,
  note: null,
  closes: false,
};

const group = (signature: string) =>
  new ErrorGroup({
    signature,
    count: 3,
    sample: new ErrorSample({
      worker: "api",
      kind: "HTTP 503",
      where: null,
      message: "boom",
    }),
  });

describe("threadingOf", () => {
  test("a sign-up starts the person's thread", () => {
    expect(
      threadingOf(
        new SignedUp({
          userId: "usr_1",
          email: "ada@example.com",
          name: null,
          admission: null,
          at,
        }),
        Facts.none,
      ),
    ).toEqual({ ...alone, anchors: ["person:usr_1"] });
  });

  test("a workspace replies in its creator's thread, and is noted there", () => {
    expect(
      threadingOf(
        new WorkspaceCreated({
          workspaceId: "org_1",
          name: "Acme <Labs>",
          slug: "acme",
          creatorId: "usr_1",
          creatorEmail: "ada@example.com",
          at,
        }),
        Facts.none,
      ),
    ).toEqual({
      ...alone,
      replyTo: "person:usr_1",
      anchors: ["workspace:org_1"],
      note: "Made workspace Acme &lt;Labs&gt;",
    });
  });

  test("an environment's milestones reply in its workspace's thread, each noted", () => {
    const facts = environment();
    expect(
      [
        new FirstRequest({ environmentId, source: "stripe", at }),
        new FirstDelivery({ environmentId, via: "listen", at }),
        new MachineLinked({ environmentId, at }),
      ].map((notice) => threadingOf(notice, facts)),
    ).toEqual(
      [
        "First webhook into production in Acme &lt;Labs&gt;",
        "First delivery from production in Acme &lt;Labs&gt;",
        "First machine linked to production in Acme &lt;Labs&gt;",
      ].map((note) => ({ ...alone, replyTo: "workspace:org_1", note })),
    );
    expect(
      threadingOf(new MachineLinked({ environmentId, at }), environment(true))
        .note,
    ).toBe(
      "First machine linked to a member's local environment in Acme &lt;Labs&gt;",
    );
  });

  test("a milestone of an environment the directory does not have is a message of its own", () => {
    expect(
      threadingOf(
        new FirstRequest({ environmentId, source: null, at }),
        Facts.none,
      ),
    ).toEqual(alone);
  });

  test("a finding starts its thread when new, and replies in it, broadcast, when said again", () => {
    const found = new StorageNearLimit({
      environmentId,
      name: "production",
      slug: "k3v8q2p4m7x9",
      local: false,
      workspaceId: "org_1",
      workspaceName: "Acme",
      bytes: 9,
      limitBytes: 10,
      readAt: at,
    });
    const key = `finding:storage:${environmentId}`;
    expect(
      threadingOf(new Finding({ found, since: null, at }), Facts.none),
    ).toEqual({
      ...alone,
      anchors: [key],
      broadcast: true,
    });
    expect(
      threadingOf(new Finding({ found, since: at, at }), Facts.none),
    ).toEqual({
      ...alone,
      replyTo: key,
      anchors: [key],
      broadcast: true,
    });
  });

  test("a finding's end replies in its thread, broadcast, notes when, and closes it", () => {
    expect(
      threadingOf(
        new Recovered({
          check: "operators",
          key: "operators",
          since: DateTime.makeUnsafe("2026-12-01T07:40:00Z"),
          at,
        }),
        Facts.none,
      ),
    ).toEqual({
      ...alone,
      replyTo: "finding:operators",
      broadcast: true,
      note: "Over at 2026-12-01 10:10 UTC, after 2 hours",
      closes: true,
    });
    // The operators' list finding's key, as `Found.keyOf` makes it.
    expect(
      threadingOf(
        new Finding({ found: new OperatorListUnreadable({}), since: at, at }),
        Facts.none,
      ).replyTo,
    ).toBe("finding:operators");
  });

  test("new errors start a thread for each error they list", () => {
    expect(
      threadingOf(
        new NewErrors({ groups: [group("aaaa"), group("bbbb")], more: 4, at }),
        Facts.none,
      ),
    ).toEqual({ ...alone, anchors: ["error:aaaa", "error:bbbb"] });
  });

  test("a roll-up replies in the thread it names, quietly, or is a message of its own", () => {
    expect(
      threadingOf(
        new ErrorsRolledUp({
          groups: [group("aaaa")],
          more: 0,
          at,
          thread: "error:aaaa",
        }),
        Facts.none,
      ),
    ).toEqual({ ...alone, replyTo: "error:aaaa" });
    expect(
      threadingOf(
        new ErrorsRolledUp({ groups: [group("aaaa")], more: 0, at }),
        Facts.none,
      ),
    ).toEqual(alone);
  });

  test("what operators did and the digest are messages of their own", () => {
    expect(
      threadingOf(
        new OperatorActed({
          entryId: "opa_1",
          operatorEmail: "op@example.com",
          action: "environment.suspend",
          target: null,
          reason: null,
          outcome: "succeeded",
          recorded: true,
          at,
        }),
        Facts.none,
      ),
    ).toEqual(alone);
    const none = { now: 0, before: 0 };
    expect(
      threadingOf(
        new Digest({
          from: at,
          until: at,
          signUps: none,
          workspacesCreated: none,
          activeWorkspaces: none,
          requests: none,
          delivered: none,
          failed: none,
          attempts: none,
          busiest: [],
          people: 0,
          workspaces: 0,
          environments: 0,
          at,
        }),
        Facts.none,
      ),
    ).toEqual(alone);
  });
});

describe("noteOf", () => {
  test("names an environment the directory does not have by its identifier", () => {
    expect(noteOf(new MachineLinked({ environmentId, at }), Facts.none)).toBe(
      `First machine linked to environment \`${environmentId}\``,
    );
  });
});

describe("withNotes", () => {
  const first = new SlackMessage({
    text: "New sign-up: ada@example.com",
    blocks: [
      new Section({ text: "New sign-up: ada@example.com" }),
      new Context({ elements: ["account `usr_1`"] }),
    ],
  });

  test("is the first message as it was when there are no notes", () => {
    expect(withNotes(first, [])).toEqual(first);
  });

  test("adds each note as a quiet line under it, and keeps its text", () => {
    const noted = withNotes(first, [
      "Made workspace Acme",
      "First webhook into production",
    ]);
    expect(noted.text).toBe(first.text);
    expect(noted.blocks).toEqual([
      ...first.blocks,
      new Context({ elements: ["Made workspace Acme"] }),
      new Context({ elements: ["First webhook into production"] }),
    ]);
  });

  test("shows the last few, after a count of those before them", () => {
    const notes = Array.from(
      { length: notesShown + 2 },
      (_, n) => `note ${n + 1}`,
    );
    const added = withNotes(first, notes).blocks.slice(first.blocks.length);
    expect(added).toEqual([
      new Context({ elements: ["2 earlier notes…"] }),
      ...notes.slice(2).map((note) => new Context({ elements: [note] })),
    ]);
  });
});

describe("a deploy's thread", () => {
  const deploy = {
    stage: "prod",
    runId: "42",
    runUrl: "https://github.com/durablehooks/durablehooks/actions/runs/42",
    commit: "3f9c2a1",
    subject: "Fix the pager",
    actor: "ada",
    at,
  };

  test("its start starts it; its end replies, notes the outcome and closes it, shown in the channel unless it succeeded", () => {
    expect(threadingOf(new DeployStarted(deploy), Facts.none)).toEqual({
      ...alone,
      anchors: ["deploy:42"],
    });
    for (const [outcome, broadcast, note] of [
      ["succeeded", false, "Deployed at 2026-12-01 10:10 UTC"],
      ["failed", true, "Failed to deploy at 2026-12-01 10:10 UTC"],
      ["skipped", true, "Not deployed at 2026-12-01 10:10 UTC"],
    ] as const) {
      expect(
        threadingOf(
          new DeployEnded({ ...deploy, outcome, hint: null }),
          Facts.none,
        ),
      ).toEqual({
        ...alone,
        replyTo: "deploy:42",
        broadcast,
        note,
        closes: true,
      });
    }
  });
});
