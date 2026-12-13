/**
 * One source (`/env/:id/sources/:source`, docs/signatures.md, "The
 * dashboard"): where its webhooks come from and how they are verified.
 * Its head is its name, what it verifies as and how it stands, as badges,
 * and the address to give its provider, said once, with a copy button.
 *
 * - For a source that verifies: the steps that connect its provider,
 *   marked done from what the environment can see (`SourceSetup.steps`),
 *   each open step with what it needs under it, so the next thing to do
 *   is the first thing on the screen, at a phone's width too:
 *   1. the address, with where it goes at the provider (the preset's
 *      `addressAt`), drawn here instead of under the name until a webhook
 *      from the provider has come;
 *   2. the secret's form itself (`SecretSection`, embedded), with where
 *      the provider shows it, while there is none;
 *   3. a webhook from the provider verified: waiting for one, or the
 *      newest that failed and why.
 *   Gone once all three are done. A test event never ticks a step: it is
 *   signed here with the very secret it is checked with, so it says
 *   nothing of what the provider was given. Once the source has a secret,
 *   the secret's section (rolled or removed there) is beside the facts.
 *   **Send test event** (`TestEventSection`) only once it can be signed:
 *   a source with no secret would send it unsigned, to fail. What it
 *   holds, with **Check N again** (`CheckHeldSection`), and its last
 *   failures.
 * - In report mode: the lines that hold failures instead.
 * - For a source that does not verify: what to add to the config file,
 *   and the command that applies it. Verification is routing, and routing
 *   is the config file's: this screen never changes it.
 *
 * Each fact once: how many are held is the head's standing (and the
 * button's count), how it verifies and in which mode its badges, so the
 * facts beside the sections are only what the head does not say, with the
 * newest webhook from the provider, its verdict and where its deliveries
 * stand, which opens its timeline. The commands that do from `dh` what its
 * buttons do are in one folded `CLI` disclosure at the foot of the screen
 * (`components/CliCommands.ts`).
 *
 * Everything is read from the sources' overview, its newest requests from
 * the requests list narrowed to this source, and the last failures from
 * the same list narrowed to failed. None is copied into the Model: this
 * screen holds nothing of its own, and its sections what a person did in
 * each.
 */
import * as AgentPrompt from "../../domain/AgentPrompt.ts";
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
import { DeliverySummary, failureOf, Problem } from "../../components/Parts.ts";
import { ProviderMark } from "../../components/Provider.ts";
import { TestMark, VerdictMark } from "../../components/Verification.ts";
import * as RoutingCommands from "../../domain/RoutingCommands.ts";
import * as SignatureCommands from "../../domain/SignatureCommands.ts";
import * as SourceSetup from "../../domain/SourceSetup.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import * as Verdict from "../../domain/Verdict.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { GetSources } from "../../queries/GetSources.ts";
import { SourceEvents } from "../../queries/SourceEvents.ts";
import { ListRequests } from "../../queries/ListRequests.ts";
import { AppRoute, href, directoryHref } from "../../routes.ts";
import { CheckHeldSection } from "./CheckHeldSection.ts";
import { SourceDelivery } from "./SourceDelivery.ts";
import { SecretSection } from "./SecretSection.ts";
import { TestEventSection, triggerCommand } from "./TestEventSection.ts";

const SourceRoute = AppRoute.subset(["Source"]);

/** The docs page that says how a source verifies. */
const verifyingDocs = "/docs/verifying-signatures";

/** How many of its last failures the screen lists. */
export const failuresShown = 5;

/**
 * Whether a test event sent from the source can be signed: one that does
 * not verify is sent unsigned, as it is checked by nothing, and one that
 * verifies needs a secret, or it is sent unsigned and fails.
 */
export const signable = (source: SourceOverview): boolean =>
  source.verify === null || source.secret !== null;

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
    routing: {
      query: GetRouting,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    sources: {
      query: GetSources,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    recent: {
      query: SourceEvents,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        source: props.route.params.source,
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
      AppRoute.Connections({
        params: { environmentId },
        search: { section: "sources" },
      }),
    );

    // The address, with its copy button: under the name, or in the
    // step that asks for it.
    const addressRow = (className: string) =>
      FlowAddress(h, { class: cn("w-fit max-w-full text-sm", className) })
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
        );

    const waiting = (text: string) =>
      Status(h, { class: cn("text-muted-foreground") }).children(
        Dot(h, { tone: "warning", class: cn("animate-pulse") }),
        text,
      );

    const requestHref = (requestId: RequestListEntry["id"]) =>
      href(AppRoute.Request({ params: { environmentId, requestId } }));

    /**
     * What an open step needs, under its title. The last waits for the
     * secret: until it is set, every webhook fails.
     */
    const stepBody = (
      source: SourceOverview,
      step: SourceSetup.Step,
      newest: RequestListEntry | undefined,
      failuresFirst: boolean,
    ) => {
      const provider = SourceSetup.providerOf(source.verify);
      switch (step.id) {
        case "address": {
          const where = SourceSetup.addressWhere(source.verify);
          return StepBody(h, {
            class: cn("mt-2 flex flex-col gap-1.5"),
          }).children(
            addressRow("").key("step-address"),
            where !== undefined &&
              h.p
                .attr("data-slot", "address-where")
                .class(cn("text-sm text-muted-foreground"))
                .children(where),
          );
        }
        case "secret":
          return StepBody(h).children(
            SecretSection(h, {
              key: "step-secret",
              props: {
                environmentId,
                source: name,
                verify: source.verify,
                secret: source.secret,
                now,
                pushed,
                embedded: true,
              },
            }),
          );
        case "verified": {
          if (source.secret === null) return false;
          // The newest from the provider failed: why, unless the failures
          // lead the screen and say it already.
          if (newest !== undefined) {
            const verification = newest.verification;
            const reason =
              verification === null
                ? undefined
                : Verdict.reasonOf(verification.check);
            return (
              !failuresFirst &&
              StepBody(h, { class: cn("mt-2") }).children(
                h.a
                  .attrs({
                    "data-slot": "newest-from-sender",
                    href: requestHref(newest.id),
                  })
                  .class(
                    cn(
                      "flex min-w-0 items-start gap-2 text-sm text-foreground no-underline hover:underline",
                    ),
                  )
                  .children(
                    VerdictMark(h, verification, { class: cn("mt-0.5") }),
                    h.span
                      .class(cn("min-w-0 text-muted-foreground"))
                      .children(
                        reason === undefined || verification === null
                          ? "Not verified"
                          : Verdict.reasonText(reason, verification.scheme),
                      ),
                  ),
              )
            );
          }
          return StepBody(h, { class: cn("mt-2") }).children(
            h.div
              .attrs({ role: "status", "aria-live": "polite" })
              .class(cn("flex min-w-0 flex-wrap items-center gap-1 text-sm"))
              .children(
                waiting(`Waiting for ${provider}…`),
                InfoTip(h, {
                  key: "tests-tip",
                  props: {
                    text: "A test event is signed by Durablehooks with this secret, so it does not show the provider is set up",
                    label: "Why a test event does not count",
                  },
                }),
              ),
          );
        }
      }
    };

    const setup = (
      source: SourceOverview,
      steps: ReadonlyArray<SourceSetup.Step>,
      newest: RequestListEntry | undefined,
      failuresFirst: boolean,
    ) =>
      Card(h, { class: cn("overflow-hidden") })
        .attr("data-slot", "connect-source")
        .children(
          CardHeader(h).children(
            CardTitle(h).children(
              `Connect ${SourceSetup.providerOf(source.verify)}`,
            ),
            h.span.class(cn("flex-1")),
            TextLink(h, { href: verifyingDocs, class: cn("text-xs") }).children(
              "Docs",
            ),
          ),
          CardContent(h).children(
            Steps(h, { label: `Connect ${name}` }).children(
              steps.map((step, index) => {
                // The last is reached once there is a secret to check with.
                const upcoming =
                  step.id === "verified" && source.secret === null;
                return Step(h, { number: index + 1, done: step.done, upcoming })
                  .key(step.id)
                  .attr("data-step", step.id)
                  .children(
                    StepBody(h).children(
                      StepTitle(h, {
                        title: step.title,
                        done: step.done,
                        upcoming,
                      }),
                    ),
                    !step.done && stepBody(source, step, newest, failuresFirst),
                    step.id === "verified" &&
                      !step.done &&
                      source.secret !== null &&
                      AsyncResult.isSuccess(h.queries.recent) &&
                      newest === undefined &&
                      source.counts.received > 0 &&
                      h.p
                        .attr("data-slot", "test-explanation")
                        .class(cn("mt-2 text-sm text-muted-foreground"))
                        .children(
                          `Test events check your handler. Send a webhook from ${SourceSetup.providerOf(source.verify)} to finish setup.`,
                        ),
                  );
              }),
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
     * A row of the last failures: its mark (held, or delivered anyway),
     * whether it is a test, why, and when.
     */
    const failureRow = (item: RequestListEntry) => {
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
              VerdictMark(h, item.verification),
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

    // Its last failures, held or delivered anyway, each row marked which.
    // How many are held is the head's standing and the button's, so the
    // title carries no count.
    const held = (source: SourceOverview) =>
      Card(h, { class: cn("overflow-hidden") })
        .attrs({ id: "failures", "data-slot": "source-failures" })
        .children(
          CardHeader(h).children(
            CardTitle(h).children("Failed verification"),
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
            onInitial: () => Loading(h, { shape: "table" }),
            onFailure: (failed) => Problem(h, failureOf(failed)),
            onSuccess: ({ value: page }) =>
              page.items.length === 0
                ? State(h, { title: "Nothing has failed" })
                : Table(h).children(
                    TableBody(h).children(page.items.map(failureRow)),
                  ),
          }),
        );

    // What the head does not say: the tolerance, where it goes, and the
    // day's count, with what failed beside it when anything did. How it
    // verifies, its mode and what it holds are the head's badges.
    const listeners = new Set(
      AsyncResult.isSuccess(h.queries.routing)
        ? Object.entries(h.queries.routing.value.definition.destinations)
            .filter(([, destination]) => destination.via === "listen")
            .map(([name]) => name)
        : [],
    );
    const facts = (source: SourceOverview, showLatest: boolean) =>
      Details(h).children(
        // The newest webhook from the provider, never a test event: its
        // verdict, where its deliveries stand, and its timeline a click
        // away. Said once its requests are read.
        showLatest &&
          AsyncResult.isSuccess(h.queries.recent) &&
          Detail(h, {
            class: cn("grid-cols-1 gap-1"),
            label: `Last from ${SourceSetup.providerOf(source.verify)}`,
            value: senderLink(
              SourceSetup.fromSender(h.queries.recent.value.items),
            ),
          }),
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
              : source.destinations.map((destination) =>
                  h.span
                    .key(destination)
                    .class(cn("flex flex-wrap items-center gap-x-2"))
                    .children(
                      h.span.children(
                        listeners.has(destination)
                          ? `${destination} via dh listen`
                          : destination,
                      ),
                      TextLink(h, {
                        href: `${directoryHref(environmentId, "destinations")}#destination-${destination}`,
                        class: cn("text-xs"),
                      })
                        .attr("aria-label", `Signing secret for ${destination}`)
                        .children("Signing secret"),
                    ),
                ),
          class: cn(
            "grid-cols-1 gap-1 [&_dd>span]:whitespace-normal [&_dd>span]:break-words",
          ),
        }),
        Detail(h, {
          label: "Last day",
          class: cn("grid-cols-1 gap-1 [&_dd>span]:whitespace-normal"),
          value: [
            `${Format.count(source.counts.received)} received`,
            source.counts.failed > 0 &&
              ` · ${Format.count(source.counts.failed)} failed verification`,
          ],
        }),
      );

    const senderLink = (newest: RequestListEntry | undefined) =>
      newest === undefined
        ? "—"
        : h.a
            .attrs({
              "data-slot": "last-from-sender",
              href: requestHref(newest.id),
              title: Format.moment(newest.receivedAt),
            })
            .class(
              cn(
                "inline-flex min-w-0 flex-wrap items-center gap-2 text-foreground no-underline hover:underline",
              ),
            )
            .children(
              VerdictMark(h, newest.verification),
              // A held one is given no delivery: its mark says so.
              !newest.held && DeliverySummary(h, newest.deliveries),
              h.span
                .class(cn("text-muted-foreground"))
                .children(Format.ago(now, newest.receivedAt)),
            );

    // A signature is evidence about the sender. The app's own HTTP
    // response and any action to recover it belong alongside that event.
    const deliveredTo = (source: SourceOverview, newest: RequestListEntry) =>
      Card(h)
        .key(newest.id)
        .attr("data-slot", "source-delivery")
        .children(
          CardHeader(h, { class: cn("flex-wrap") }).children(
            CardTitle(h).children(
              `Last from ${SourceSetup.providerOf(source.verify)}`,
            ),
            h.span.class(cn("flex-1")),
            TextLink(h, { href: requestHref(newest.id) }).children(
              "Open timeline",
            ),
          ),
          CardContent(h, { class: cn("grid gap-3 text-sm") }).children(
            h.div
              .class(cn("flex flex-wrap items-center gap-2"))
              .children(
                newest.eventType != null &&
                  Code(h)
                    .class(cn("min-w-0 wrap-anywhere"))
                    .children(newest.eventType),
                senderLink(newest),
              ),
            SourceDelivery(h, {
              key: newest.id,
              props: {
                environmentId,
                requestId: newest.id,
                source: name,
                destinations: source.destinations,
              },
            }),
          ),
        );

    // The screen's one way to the terminal: what its buttons do, from dh.
    const terminal = (source: SourceOverview) =>
      CliCommands(h, {
        commands: [
          ...source.destinations
            .filter((destination) => listeners.has(destination))
            .map((destination) => ({
              key: `key-${destination}`,
              label: `Copy the command to load the signing secret for ${destination}`,
              text: `export DURABLEHOOKS_SIGNING_SECRET="$(${SignatureCommands.revealDestination(target, destination)})"`,
            })),
          ...(source.destinations.some((destination) =>
            listeners.has(destination),
          )
            ? [
                {
                  key: "listen",
                  text: `dh listen${SignatureCommands.targetFlags(target)}`,
                  label: "Copy the command to forward webhooks to your machine",
                },
              ]
            : []),
          ...(source.heldNow.count > 0
            ? [
                {
                  key: "verify-held",
                  text: SignatureCommands.verifyHeld(target, name),
                  label: "Copy the command that checks them again",
                },
              ]
            : []),
          ...(signable(source)
            ? [
                {
                  key: "trigger",
                  text: triggerCommand(target, name, source.verify),
                  label: "Copy the command that sends a test event",
                },
              ]
            : []),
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

    // An unavailable history says nothing about setup. Keep the secret
    // editable even when we cannot tell which steps are complete.
    const screen = (source: SourceOverview) => {
      const alert = SourceSetup.alertOf(source);
      const verify = source.verify;
      // Held or failing, what it held leads the screen: that is the work.
      const failuresFirst = alert !== undefined && alert._tag !== "Unsecured";
      const recent = h.queries.recent;
      const newest = AsyncResult.isSuccess(recent)
        ? SourceSetup.fromSender(recent.value.items)
        : undefined;
      const delivery =
        newest !== undefined &&
        !newest.held &&
        source.destinations.length > 0 &&
        (verify === null || newest.verification?.status === "verified")
          ? newest
          : undefined;
      const read =
        verify !== null && AsyncResult.isSuccess(recent)
          ? SourceSetup.steps(source, recent.value.items)
          : undefined;
      const steps = read !== undefined && !allDone(read) ? read : undefined;
      // The address goes in its step while that is open, and is said once.
      const addressInStep =
        steps?.some((step) => step.id === "address" && !step.done) === true;
      const standing = SourceSetup.standingWhileSetUp(
        SourceSetup.standing(source),
        read,
      );
      const setupOf = () =>
        verify === null
          ? notVerifying().key("setup")
          : steps !== undefined &&
            setup(source, steps, newest, failuresFirst).key("setup");
      return [
        // The source, what it verifies as and how it stands: the badges
        // say it, and the address under them is the one fact more.
        PageHeader(h, {
          title: name,
          actions: CopyButton(h, {
            key: "source-setup",
            props: {
              label: "Copy setup for agent",
              caption: "Copy setup for agent",
              text: AgentPrompt.setup(
                environmentId,
                "receive",
                verify?.preset?.name,
              ),
            },
          }),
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
              (standing.fix !== null || read !== undefined) &&
              Badge(h, { variant: "warning" }).children("Report mode"),
            // How it stands, in Connections' words.
            Status(h, {
              class: cn(standing.tone === "none" && "text-muted-foreground"),
            })
              .attr("data-slot", "source-standing")
              .children(Dot(h, { tone: standing.tone }), standing.label),
          ],
        }),
        !addressInStep && addressRow("-mt-2 mb-4").key("address"),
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
              delivery !== undefined && deliveredTo(source, delivery),
              failuresFirst && held(source).key("failures"),
              AsyncResult.isFailure(recent) &&
                Problem(h, failureOf(recent)).key("sender-error"),
              setupOf(),
              verify?.mode === "report" &&
                (standing.fix !== null || read !== undefined) &&
                reportMode(source).key("report"),
              signable(source) &&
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
                facts(source, delivery === undefined),
                // A missing secret normally goes in step two. If that
                // history read fails the form must still be reachable.
                (source.secret !== null ||
                  (verify !== null && AsyncResult.isFailure(recent))) &&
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
        BreadcrumbLink(h, { href: connections }).children("Sources"),
        BreadcrumbSeparator(h),
        BreadcrumbCurrent(h).children(Code(h).children(name)),
      ),
      AsyncResult.match(h.queries.sources, {
        onInitial: () => Loading(h, { shape: "detail" }),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: overview }) => {
          const source = overview.sources.find((each) => each.name === name);
          // The overview lists only the busiest sources routing does not
          // name: one left out may well have sent webhooks today.
          return source === undefined && overview.unlisted > 0
            ? State(h, {
                title: "Not connected",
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
                  text: "No connection or recent requests for this source.",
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
  Component.provide([
    GetRouting.layer,
    GetSources.layer,
    SourceEvents.layer,
    ListRequests.layer,
  ]),
);
