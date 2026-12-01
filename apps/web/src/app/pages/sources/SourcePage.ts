/**
 * One source (`/env/:id/sources/:source`, docs/signatures.md, "The
 * dashboard"): where its webhooks come from and how they are verified.
 * Its head is its name, what it verifies as and how it stands, as badges,
 * and the address to give its provider, said once, with a copy button.
 *
 * - For a source that verifies: the steps that connect its provider,
 *   drawn as connecting a machine's are and marked done from what the
 *   environment can see (`SourceSetup.steps`): the address added at the
 *   provider, the secret set, a webhook verified; each a title, and gone
 *   once all three are done. Its secret, set, rolled or removed here
 *   (`SecretSection`), with a banner above everything while it has none.
 *   **Send test event** (`TestEventSection`). What it holds, with
 *   **Check N again** (`CheckHeldSection`), and its last failures.
 * - In report mode: the lines that hold failures instead.
 * - For a source that does not verify: what to add to the config file,
 *   and the command that applies it. Verification is routing, and routing
 *   is the config file's: this screen never changes it.
 *
 * Each fact once: how many are held is the head's standing (and the
 * button's count), how it verifies and in which mode its badges, so the
 * facts beside the sections are only what the head does not say. The
 * commands that do from `dh` what its buttons do are in one folded `CLI`
 * disclosure at the foot of the screen (`components/CliCommands.ts`).
 *
 * Everything is read from the sources' overview, and the last failures
 * from the requests list narrowed to this source and failed. Neither is
 * copied into the Model: this screen holds nothing of its own, and its
 * sections what a person did in each.
 */
import type { SourceOverview } from "@durablehooks/api/Sources";
import type { RequestListEntry } from "@durablehooks/api/Verdicts";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import {
  Breadcrumb,
  BreadcrumbCurrent,
  BreadcrumbLink,
  BreadcrumbSeparator,
} from "#ui/breadcrumb";
import { buttonVariants } from "#ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "#ui/card";
import { Code } from "#ui/code";
import { Detail, Details } from "#ui/details";
import { Page, PageHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
import { FlowAddress } from "#ui/flow";
import { TextLink } from "#ui/link";
import { InfoTip } from "#ui/tooltip";
import { allDone, Step, StepBody, Steps, StepTitle } from "#ui/steps";
import { RowLink, Table, TableBody, TableCell, TableRow } from "#ui/table";
import { CliCommands } from "../../components/CliCommands.ts";
import { Copyable } from "../../components/Copyable.ts";
import { CopyButton } from "../../components/CopyButton.ts";
import { failureOf, Problem } from "../../components/Parts.ts";
import { ProviderMark } from "../../components/Provider.ts";
import { TestMark, VerdictMark } from "../../components/Verification.ts";
import * as RoutingCommands from "../../domain/RoutingCommands.ts";
import * as SignatureCommands from "../../domain/SignatureCommands.ts";
import * as SourceSetup from "../../domain/SourceSetup.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import * as Verdict from "../../domain/Verdict.ts";
import { GetSources } from "../../queries/GetSources.ts";
import { ListRequests } from "../../queries/ListRequests.ts";
import { AppRoute, href } from "../../routes.ts";
import { CheckHeldSection } from "./CheckHeldSection.ts";
import { SecretSection } from "./SecretSection.ts";
import { TestEventSection, triggerCommand } from "./TestEventSection.ts";

const SourceRoute = AppRoute.subset(["Source"]);

/** The docs page that says how a source verifies. */
const verifyingDocs = "/docs/verifying-signatures";

/** How many of its last failures the screen lists. */
export const failuresShown = 5;

export const SourcePageNoDeps = Html.component({
  name: "SourcePage",
  props: Schema.Struct({
    route: SourceRoute,
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
    /** Whether the stack runs with sign-in off: its commands say `--local`. */
    local: Schema.Boolean,
    /** How fresh the page is kept: while Live, a command's change is pushed. */
    freshness: WatchRules.Freshness,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    sources: {
      query: GetSources,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    failures: {
      query: ListRequests,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        source: props.route.params.source,
        verification: "failed" as const,
        since: "all" as const,
        limit: failuresShown,
      }),
    },
  },
}).make({
  init: () => ({}),
  update: {},
  head: ({ props }) => [Head.title(props.route.params.source)],
  view: (h) => {
    const { route, now, ingest, local } = h.props;
    const pushed = WatchRules.pushes(h.props.freshness);
    const { environmentId, source: name } = route.params;
    const address = `${ingest}/${name}`;
    const target = { signIn: !local, environmentId };
    const connections = href(
      AppRoute.Connections({ params: { environmentId } }),
    );

    const setup = (
      source: SourceOverview,
      steps: ReadonlyArray<SourceSetup.Step>,
    ) =>
      Card(h, { class: cn("overflow-hidden") })
        .attr("data-slot", "connect-source")
        .children(
          CardHeader(h).children(
            CardTitle(h).children(
              `Connect ${SourceSetup.providerOf(source.verify)}`,
            ),
          ),
          CardContent(h).children(
            Steps(h, { label: `Connect ${name}` }).children(
              steps.map((step, index) =>
                Step(h, { number: index + 1, done: step.done })
                  .key(step.id)
                  .attr("data-step", step.id)
                  .children(
                    // A step is its title: what it needs is on the screen
                    // already, the address under the source's name and the
                    // secret's form, which the banner above links to.
                    StepBody(h).children(
                      StepTitle(h, { title: step.title, done: step.done }),
                    ),
                  ),
              ),
            ),
          ),
        );

    // The line to add and the command that applies it: the file's name
    // and the command say what each is.
    const notVerifying = () =>
      Card(h)
        .attr("data-slot", "not-verifying")
        .children(
          CardHeader(h).children(
            CardTitle(h).children("Set up verification"),
            h.span.class(cn("flex-1")),
            TextLink(h, { href: verifyingDocs, class: cn("text-xs") }).children(
              "Docs",
            ),
          ),
          CardContent(h).children(
            Copyable(h, {
              key: "snippet",
              name: "durablehooks.config.ts",
              text: SignatureCommands.verifySnippet(name),
              label: "Copy the line to add to the config file",
              class: cn("mt-0"),
            }),
            Copyable(h, {
              key: "apply",
              text: RoutingCommands.apply(target),
              label: "Copy the command that applies it",
            }),
          ),
        );

    const reportMode = (source: SourceOverview) => {
      const snippet = SignatureCommands.enforceSnippet(
        name,
        source.verify?.preset?.name ?? null,
        source.verify?.toleranceSeconds ?? null,
      );
      return Banner(h, { variant: "warning", class: cn("mb-0 items-start") })
        .attr("data-slot", "report-mode")
        .children(
          Dot(h, { tone: "warning", class: cn("mt-1.5") }),
          h.div.class(cn("min-w-0 flex-1")).children(
            // The header's badge says it reports; this is how to hold
            // failures instead, with what reporting does on asking.
            h.div.class(cn("flex items-center gap-1")).children(
              h.strong.class(cn("font-medium")).children("Hold failures"),
              InfoTip(h, {
                key: "report",
                props: {
                  text: "In report mode a webhook that fails is delivered, marked x-durablehooks-verified: false",
                  label: "About report mode",
                },
              }),
            ),
            snippet === undefined
              ? h.p
                  .class(cn("mt-2 text-muted-foreground"))
                  .children(
                    "Take ",
                    Code(h).children('mode: "report"'),
                    " out of its verify in the config file.",
                  )
              : Copyable(h, {
                  key: "enforce",
                  name: "durablehooks.config.ts",
                  text: snippet,
                  label: "Copy the line that enforces",
                }),
            Copyable(h, {
              key: "apply-enforce",
              text: RoutingCommands.apply(target),
              label: "Copy the command that applies it",
            }),
          ),
        );
    };

    /**
     * A row of the last failures: its mark only where it is not the
     * card's own word (a held one among held ones says nothing more),
     * whether it is a test, why, and when.
     */
    const failureRow = (heldCard: boolean) => (item: RequestListEntry) => {
      const mark = Verdict.markOf(item.verification);
      const reason =
        item.verification === null
          ? undefined
          : Verdict.reasonOf(item.verification.check);
      return TableRow(h, { link: true })
        .key(item.id)
        .children(
          TableCell(h, { class: cn("w-0 whitespace-nowrap") }).children(
            RowLink(h, {
              href: href(
                AppRoute.Request({
                  params: { environmentId, requestId: item.id },
                }),
              ),
              class: cn("inline-flex items-center gap-1.5"),
            }).children(
              mark !== (heldCard ? "held" : "delivered")
                ? VerdictMark(h, item.verification)
                : // The link still needs a name: the card's word, unseen.
                  mark !== null &&
                    h.span
                      .class(cn("sr-only"))
                      .children(Verdict.markLabels[mark]),
              item.test && TestMark(h),
            ),
          ),
          // The reason is the row's point: it wraps rather than be cut.
          TableCell(h, {
            class: cn("max-w-none whitespace-normal text-muted-foreground"),
          }).children(
            h.span
              .class(cn("line-clamp-2"))
              .children(
                reason === undefined || item.verification === null
                  ? "Failed verification"
                  : Verdict.reasonText(reason, item.verification.scheme),
              ),
          ),
          TableCell(h, {
            align: "end",
            class: cn("whitespace-nowrap text-muted-foreground"),
          })
            .attr("title", Format.moment(item.receivedAt))
            .children(Format.ago(now, item.receivedAt)),
        );
    };

    // What it holds, when anything is held; otherwise its last failures,
    // as report mode delivers them. How many are held is the head's
    // standing and the button's, so the title carries no count.
    const held = (source: SourceOverview) => {
      const heldCard = source.heldNow.count > 0;
      return Card(h, { class: cn("overflow-hidden") })
        .attrs({ id: "failures", "data-slot": "source-failures" })
        .children(
          CardHeader(h).children(
            CardTitle(h).children(heldCard ? "Held" : "Failed verification"),
            h.span.class(cn("flex-1")),
            h.a
              .class(buttonVariants({ variant: "outline", size: "sm" }))
              .attr(
                "href",
                href(
                  AppRoute.Requests({
                    params: { environmentId },
                    search: { source: name, verification: "failed" },
                  }),
                ),
              )
              .children("See all"),
          ),
          // Report mode, and a source that no longer verifies, hold
          // nothing new, but what was held before is still held.
          (source.verify?.mode === "enforce" || source.heldNow.count > 0) &&
            CheckHeldSection(h, {
              props: {
                environmentId,
                source: name,
                held: SourceSetup.heldCount(source),
                pushed,
              },
            }),
          AsyncResult.match(h.queries.failures, {
            onInitial: () => Loading(h),
            onFailure: (failed) => Problem(h, failureOf(failed)),
            onSuccess: ({ value: page }) =>
              page.items.length === 0
                ? State(h, { title: "Nothing has failed" })
                : Table(h).children(
                    TableBody(h).children(page.items.map(failureRow(heldCard))),
                  ),
          }),
        );
    };

    // What the head does not say: the tolerance, where it goes, and the
    // day's count, with what failed beside it when anything did. How it
    // verifies, its mode and what it holds are the head's badges.
    const facts = (source: SourceOverview) =>
      Details(h).children(
        source.verify?.toleranceSeconds !== null &&
          source.verify?.toleranceSeconds !== undefined &&
          Detail(h, {
            label: "Tolerance",
            value: `${Format.span(source.verify.toleranceSeconds * 1000)} either way`,
          }),
        Detail(h, {
          label: "Sends to",
          value:
            source.destinations.length === 0
              ? "Nowhere"
              : source.destinations.join(", "),
        }),
        Detail(h, {
          label: "Last day",
          value: [
            `${Format.count(source.counts.received)} received`,
            source.counts.failed > 0 &&
              ` · ${Format.count(source.counts.failed)} failed verification`,
          ],
        }),
      );

    // The screen's one way to the terminal: what its buttons do, from dh.
    const terminal = (source: SourceOverview) =>
      CliCommands(h, {
        commands: [
          ...(source.heldNow.count > 0
            ? [
                {
                  key: "verify-held",
                  text: SignatureCommands.verifyHeld(target, name),
                  label: "Copy the command that checks them again",
                },
              ]
            : []),
          {
            key: "trigger",
            text: triggerCommand(target, name, source.verify),
            label: "Copy the command that sends a test event",
          },
          ...(source.verify !== null || source.secret !== null
            ? [
                {
                  key: "set-secret",
                  text:
                    source.secret === null
                      ? SignatureCommands.setSecret(target, name)
                      : SignatureCommands.rollSecret(target, name),
                  label: "Copy the command that sets the secret",
                },
              ]
            : []),
        ],
      });

    // Steps not all done yet; once they are, the card goes.
    const setupOf = (source: SourceOverview) => {
      if (source.verify === null) return notVerifying().key("setup");
      const steps = SourceSetup.steps(source);
      return !allDone(steps) && setup(source, steps).key("setup");
    };

    const screen = (source: SourceOverview) => {
      const alert = SourceSetup.alertOf(source);
      const standing = SourceSetup.standing(source);
      const verify = source.verify;
      // Held or failing, what it held leads the screen: that is the work.
      const failuresFirst = alert !== undefined && alert._tag !== "Unsecured";
      return [
        // The source, what it verifies as and how it stands: the badges
        // say it, and the address under them is the one fact more.
        PageHeader(h, {
          title: name,
          beside: [
            // The provider it verifies as, by its mark: a Stripe source
            // reads as one at a glance. One written out as a pattern is
            // its pattern's name.
            verify?.preset !== null && verify?.preset !== undefined
              ? Badge(h)
                  .attrs({
                    "data-slot": "provider",
                    "data-provider": verify.preset.name,
                    title: `Verifies with ${verify.preset.title}'s built-in preset`,
                  })
                  .children(
                    ProviderMark(h, verify.preset, { size: "xs" }),
                    verify.preset.title,
                  )
              : verify !== null &&
                Badge(h)
                  .attrs({ "data-slot": "provider", title: "Verifies with" })
                  .children(SourceSetup.schemeTitle(verify)),
            verify?.mode === "report" &&
              Badge(h, { variant: "warning" }).children("Report mode"),
            // How it stands, in Connections' words.
            Status(h, {
              class: cn(standing.tone === "none" && "text-muted-foreground"),
            })
              .attr("data-slot", "source-standing")
              .children(Dot(h, { tone: standing.tone }), standing.label),
          ],
        }),
        FlowAddress(h, { class: cn("-mt-2 mb-4 w-fit max-w-full text-sm") })
          .key("address")
          .attr("data-slot", "source-address")
          .children(
            h.span.attr("title", address).children(address),
            CopyButton(h, {
              key: "copy-address",
              props: {
                text: address,
                label: `Copy the address ${name} is sent to`,
              },
            }),
          ),
        // A source with no secret: what becomes of its webhooks, and what
        // puts it right, which is in the other column. What it holds, or
        // fails, leads the screen as a section of its own, with its count
        // and its button, so it has no banner too.
        alert?._tag === "Unsecured" &&
          Banner(h, {
            variant: "destructive",
            class: cn("items-center max-sm:items-start"),
          })
            .key("alert")
            .attrs({ role: "status", "data-slot": "source-alert" })
            .children(
              Dot(h, { tone: "destructive", class: cn("max-sm:mt-1.5") }),
              h.span
                .class(cn("min-w-0 flex-1"))
                .children(SourceSetup.alertText(source, alert)),
              " ",
              h.a
                .class(buttonVariants({ variant: "outline", size: "sm" }))
                .attr("href", "#secret")
                .children(SourceSetup.fixWords("secret", "whole")),
            ),
        // Keyed, as is everything around it that comes and goes: the
        // banner above it goes once a source is put right, and an element
        // that moved would be drawn anew, its sections with it, and what a
        // person just did in them (a test event's result) would be gone.
        h.div
          .key("columns")
          .class(
            cn("flex items-start gap-4 max-md:flex-col max-md:items-stretch"),
          )
          .children(
            h.div.class(cn("flex min-w-0 flex-1 flex-col gap-4")).children(
              failuresFirst && held(source).key("failures"),
              setupOf(source),
              verify?.mode === "report" && reportMode(source).key("report"),
              TestEventSection(h, {
                key: "test-event",
                props: { environmentId, source: name, verify, pushed },
              }),
              // A source that stopped verifying keeps what it held, and
              // the way to release it.
              !failuresFirst &&
                (verify !== null || source.heldNow.count > 0) &&
                held(source).key("failures"),
              terminal(source),
            ),
            h.div
              .class(
                cn("flex w-88 min-w-0 shrink-0 flex-col gap-4 max-md:w-full"),
              )
              .children(
                facts(source),
                (verify !== null || source.secret !== null) &&
                  SecretSection(h, {
                    props: {
                      environmentId,
                      source: name,
                      verify,
                      secret: source.secret,
                      now,
                      pushed,
                    },
                  }),
              ),
          ),
      ];
    };

    return Page(h, { width: "full" }).children(
      Breadcrumb(h).children(
        BreadcrumbLink(h, { href: connections }).children("Connections"),
        BreadcrumbSeparator(h),
        BreadcrumbCurrent(h).children(Code(h).children(name)),
      ),
      AsyncResult.match(h.queries.sources, {
        onInitial: () => Loading(h),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: overview }) => {
          const source = overview.sources.find((each) => each.name === name);
          // The overview lists only the busiest sources routing does not
          // name: one left out may well have sent webhooks today.
          return source === undefined && overview.unlisted > 0
            ? State(h, {
                title: "Not in routing",
                text: "Only the busiest sources outside routing are shown here.",
                action: h.a
                  .class(buttonVariants({ variant: "outline", size: "sm" }))
                  .attr(
                    "href",
                    href(
                      AppRoute.Requests({
                        params: { environmentId },
                        search: { source: name },
                      }),
                    ),
                  )
                  .children("See its requests"),
              })
            : source === undefined
              ? State(h, {
                  title: "No such source",
                  text: "Not in routing, and nothing received in the last day.",
                  action: h.a
                    .class(buttonVariants({ variant: "outline", size: "sm" }))
                    .attr("href", connections)
                    .children("See connections"),
                })
              : screen(source);
        },
      }),
    );
  },
});

export const SourcePage = SourcePageNoDeps.pipe(
  Component.provide([GetSources.layer, ListRequests.layer]),
);
