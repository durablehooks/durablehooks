/**
 * What needs an operator, as the control plane's Overview says it first,
 * from what the control plane already reads: the canary's report, and the
 * usage overview (the ledger's figures and the directory's sizes). Each
 * thing is a banner with a link to the screen that deals with it, most in
 * need first:
 *
 * 1. The canary may have stopped: it has not checked in `quietLimit`
 *    (`mayHaveStopped`, the Canary screen's and the notifier's own rule).
 * 2. Events the canary sent came out wrong in its window (the report's
 *    scenarios, said as the Canary screen's verdict line says them).
 * 3. A workspace whose deliveries failed a large share of the time:
 *    among the most failing, those with at least `failingAtLeast` failed
 *    and `failingShare` of what settled.
 * 4. The canary could not be read: nothing is known of it, which says
 *    nothing of the service.
 * 5. Usage reports that could not be recorded (the ledger's dead letters).
 * 6. Environments suspended now, as the directory's copy counts them.
 *
 * The canary and usage are read apart, so each says what it knows while
 * the other cannot be read. Nothing here is a tenant's data beyond what
 * the Overview already shows: a workspace's name and counts.
 *
 * Pure, so each case is a row in a table of tests.
 */
import type { CanaryReport } from "@durablehooks/api/Canary";
import type { OperatorUsageOverview } from "@durablehooks/api/AdminApi";
import { ActionName } from "@durablehooks/tenancy/domain/OperatorAction";
import type { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import type { DateTime } from "effect";
import * as Format from "#lib/format";
import { AdminRoute, href, workspaceHref } from "../routes.ts";
import * as Canary from "./Canary.ts";
import * as Usage from "./Usage.ts";

/** One thing that needs an operator. */
export interface Item {
  /** Stable among the items, for the view's keys. */
  readonly key: string;
  readonly tone: "destructive" | "warning";
  readonly title: string;
  readonly text: string;
  /** The screen that deals with it, and the link's words; none for nowhere. */
  readonly link: { readonly href: string; readonly label: string } | null;
}

/** A workspace needs a look when at least this share of what settled failed. */
export const failingShare = 0.05;

/** ...and at least this many failed: a few failures of a few are noise. */
export const failingAtLeast = 10;

/** Where the canary is read and run. */
const canaryHref = href(AdminRoute.Canary({ search: {} }));

/**
 * What the canary's report says needs an operator: `null` for a deployment
 * with no canary, `"unreadable"` when it could not be read.
 */
export const fromCanary = (
  now: DateTime.Utc,
  report: CanaryReport | null | "unreadable",
): ReadonlyArray<Item> => {
  if (report === null) return [];
  if (report === "unreadable") {
    return [
      {
        key: "canary-unreadable",
        tone: "warning",
        title: "The canary could not be read",
        text: "Nothing is known of it until it answers; this says nothing of the service.",
        link: { href: canaryHref, label: "Open the canary" },
      },
    ];
  }
  const items: Array<Item> = [];
  if (Canary.mayHaveStopped(now, report)) {
    items.push({
      key: "canary-stopped",
      tone: "destructive",
      title: "The canary may have stopped",
      text: `It checks every minute, and last checked ${Canary.when(now, report.lastCheckedAt)}.`,
      link: { href: canaryHref, label: "Open the canary" },
    });
  }
  const { wrong } = Canary.scenariosWrong(report);
  if (wrong > 0) {
    items.push({
      key: "canary-wrong",
      tone: "destructive",
      title: Canary.verdictLine(report),
      text: "Events the canary sent in the last 24 hours came out wrong.",
      link: {
        href: href(AdminRoute.Canary({ search: { verdict: "wrong" } })),
        label: "See what is wrong",
      },
    });
  }
  return items;
};

/** What the usage overview says needs an operator. */
export const fromUsage = (
  overview: Pick<
    OperatorUsageOverview,
    "failing" | "deadLetters" | "directory"
  >,
  window: UsageWindow,
): {
  readonly first: ReadonlyArray<Item>;
  readonly then: ReadonlyArray<Item>;
} => {
  const words = Usage.wordsOf(window);
  const failing = overview.failing.flatMap((workspace): Array<Item> => {
    const failed = Usage.failed(workspace.meters);
    const settled = Usage.settled(workspace.meters);
    if (
      settled === 0 ||
      failed < failingAtLeast ||
      failed / settled < failingShare
    ) {
      return [];
    }
    const name =
      workspace.workspaceId === null
        ? "Environments with no workspace"
        : (workspace.name ?? "A deleted workspace");
    return [
      {
        key: `failing:${workspace.workspaceId ?? "none"}`,
        tone: "destructive",
        title: `${name}: ${Format.percent(failed, settled)} of deliveries failed`,
        text: `${Format.count(failed)} of ${Format.count(settled)} failed in ${words.over}.`,
        link:
          workspace.workspaceId === null
            ? null
            : {
                href: workspaceHref(workspace.workspaceId, window),
                label: "Open the workspace",
              },
      },
    ];
  });
  const { total } = overview.deadLetters;
  const { suspendedEnvironments } = overview.directory;
  const then: Array<Item> = [];
  if (total > 0) {
    then.push({
      key: "dead-letters",
      tone: "warning",
      title: `${Format.count(total)} usage ${total === 1 ? "report" : "reports"} could not be recorded`,
      text: "Each environment sends its hours again until they are; the newest are listed below.",
      link: { href: "#reports-not-recorded", label: "See them" },
    });
  }
  if (suspendedEnvironments > 0) {
    then.push({
      key: "suspended",
      tone: "warning",
      title: `${Format.count(suspendedEnvironments)} ${suspendedEnvironments === 1 ? "environment is" : "environments are"} suspended`,
      text: "A suspended environment takes no webhook and sends nothing until it is resumed.",
      link: {
        href: href(
          AdminRoute.Log({
            search: { action: ActionName.make("environment.suspend") },
          }),
        ),
        label: "See who suspended them",
      },
    });
  }
  return { first: failing, then };
};

/**
 * Everything, in the order above: the canary's (stopped, wrong), the
 * failing workspaces, an unreadable canary, then reports not recorded and
 * suspended environments.
 */
export const ordered = (
  canary: ReadonlyArray<Item>,
  usage: {
    readonly first: ReadonlyArray<Item>;
    readonly then: ReadonlyArray<Item>;
  },
): ReadonlyArray<Item> => {
  const unreadable = canary.filter((item) => item.key === "canary-unreadable");
  const known = canary.filter((item) => item.key !== "canary-unreadable");
  return [...known, ...usage.first, ...unreadable, ...usage.then];
};
