/**
 * Which notices are threaded in Slack, and how (docs/notices.md,
 * "Threads"): a pure rule from a notice, and what the notifier looked up
 * for it, to where it is posted and what it leaves behind.
 *
 * A thread is known by keys (`person:<userId>`, `workspace:<id>`,
 * `finding:<key>`, `error:<signature>`), which the notifier keeps against
 * the thread's first message (`Threads`). So:
 *
 * - A person's sign-up starts their thread. The workspaces they make, and
 *   each workspace's first webhook, first delivery and first machine,
 *   reply in it, and each adds a line to the first message, which is
 *   edited: the channel shows how far each customer got without opening
 *   the thread.
 * - A finding starts a thread. Said again after its cool-down, it replies
 *   there, shown in the channel too, so it still nags. Its end replies
 *   there, shown in the channel, says it is over in the first message, and
 *   closes the thread. A finding new again (its cool-down forgotten
 *   meanwhile) starts a thread of its own.
 * - A new error starts a thread, and the hourly roll-up replies in it
 *   (`ErrorsRolledUp.thread`).
 * - A deploy's start starts a thread, and its end replies there, says how
 *   it ended on the first message, and closes it: the channel shows one
 *   message per deploy, edited to its outcome. A deploy that did not
 *   succeed is shown in the channel too, since an edit notifies nobody.
 * - The digest and what operators did are messages of their own.
 *
 * A key whose thread is not known (not yet recorded, forgotten after 30
 * days, or never kept because Slack was not set) is posted as a message of
 * its own, which is fine: the notice is still said.
 */
import { Duration } from "effect";
import type { Facts } from "./Facts.ts";
import { keyOf as findingKeyOf } from "./Found.ts";
import type { Notice } from "./Notice.ts";
import { noteOf } from "./Wording.ts";

export interface Threading {
  /** The key of the thread to reply in, if it is known; else top-level. */
  readonly replyTo: string | null;
  /** Keys to remember this post's thread under. */
  readonly anchors: ReadonlyArray<string>;
  /** A reply also shown in the channel (`reply_broadcast`). */
  readonly broadcast: boolean;
  /** A line added to the thread's first message, which is edited. */
  readonly note: string | null;
  /** The thread's key (`replyTo`) is forgotten once this is posted. */
  readonly closes: boolean;
}

/** A person's thread: the one their sign-up started. */
export const personKey = (userId: string): string => `person:${userId}`;

/** A workspace's thread: its creator's, or its own message's. */
export const workspaceKey = (workspaceId: string): string =>
  `workspace:${workspaceId}`;

/** A finding's thread, by the key its cool-down is kept by. */
export const findingKey = (key: string): string => `finding:${key}`;

/** An error's thread, by its signature. */
export const errorKey = (signature: string): string => `error:${signature}`;

/** A deploy's thread, by its workflow run's ID. */
export const deployKey = (runId: string): string => `deploy:${runId}`;

/**
 * How long a thread is kept. After that, a notice for it is a message of
 * its own: a month is longer than a customer's first steps or a finding
 * usually take.
 */
export const threadLife = Duration.days(30);

/** A message of its own, starting no thread. */
const alone: Threading = {
  replyTo: null,
  anchors: [],
  broadcast: false,
  note: null,
  closes: false,
};

export const threadingOf = (notice: Notice, facts: Facts): Threading => {
  switch (notice._tag) {
    case "SignedUp":
      return { ...alone, anchors: [personKey(notice.userId)] };
    case "WorkspaceCreated":
      return {
        ...alone,
        replyTo: personKey(notice.creatorId),
        anchors: [workspaceKey(notice.workspaceId)],
        note: noteOf(notice, facts),
      };
    case "FirstRequest":
    case "FirstDelivery":
    case "MachineLinked":
      return facts.environment === undefined
        ? alone
        : {
            ...alone,
            replyTo: workspaceKey(facts.environment.workspaceId),
            note: noteOf(notice, facts),
          };
    case "Finding": {
      const key = findingKey(findingKeyOf(notice.found));
      return {
        ...alone,
        // New, it starts a thread; said again, it replies in it.
        replyTo: notice.since === null ? null : key,
        anchors: [key],
        broadcast: true,
      };
    }
    case "Recovered":
      return {
        ...alone,
        replyTo: findingKey(notice.key),
        broadcast: true,
        note: noteOf(notice, facts),
        closes: true,
      };
    case "NewErrors":
      return {
        ...alone,
        anchors: notice.groups.map((group) => errorKey(group.signature)),
      };
    case "ErrorsRolledUp":
      return { ...alone, replyTo: notice.thread ?? null };
    case "DeployStarted":
      return { ...alone, anchors: [deployKey(notice.runId)] };
    case "DeployEnded":
      return {
        ...alone,
        replyTo: deployKey(notice.runId),
        broadcast: notice.outcome !== "succeeded",
        note: noteOf(notice, facts),
        closes: true,
      };
    case "OperatorActed":
    case "OperatorSignedIn":
    case "Digest":
    case "ErrorsSeen":
      return alone;
  }
};
