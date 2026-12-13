/**
 * One source (`/env/:id/sources/:source`, docs/signatures.md, "The
 * dashboard"): what arrived from its sender, what needs fixing, and where
 * it goes. Its head is its name, what it verifies as and how it stands,
 * as badges, and the address to give its provider, said once, with a copy
 * button.
 *
 * For a source that verifies, what leads the main column is where its
 * setup stands (`SourceSetup.progress`), read from the sender's newest
 * requests and never from how the person got here: a provider connected
 * by sign-in lands on `#test-event`, but neither that, nor the address,
 * nor a secret says the provider sends to it.
 *
 * - No secret: the steps that connect its provider (`SourceSetup.steps`),
 *   each open step with what it needs under it: the address and where it
 *   goes at the provider, until the sender has reached it, then the
 *   secret's form itself (`SecretSection`, embedded). Every webhook fails
 *   until then, which the secret's step says.
 * - A secret, and nothing from the sender verified with it: waiting for
 *   the sender, with the checks a person can make at the provider folded
 *   under it (`SourceSetup.senderChecks`). They are checks, never "add an
 *   endpoint": one connected by sign-in already has one, and is told
 *   nothing untrue. A test event is offered below, never as progress: it
 *   is signed here with the very secret it is checked with.
 * - The sender still signing with a previous secret after a roll: until
 *   when that one is accepted, and the secret to give the provider.
 * - The sender's newest failing with the secret in force: why, linked to
 *   it, and the way to put it right, which the failures below do not
 *   repeat.
 * - Verified, with the secret in force: the sender's newest, with each
 *   destination's response (`SourceDelivery.ts`), once it is the one
 *   that verified. A success before a roll certifies nothing now.
 *
 * What the app answered is evidence whatever the signature said: the
 * sender's newest, when it was delivered (not checked, failed under
 * report mode, from before the secret, signed with a previous one), keeps
 * its delivery card, under the state that says what its verdict means,
 * and never called verified by it. A source that does not verify leads
 * with it, then what to add to verify.
 *
 * The head's word is read from the same evidence
 * (`SourceSetup.standingOnScreen`), never from the day's counts, which
 * include test events: faults sent on purpose never make it Failing, and
 * requests held that are all test events never make it Held or lead.
 *
 * What the sender's webhooks hold comes next, ahead of a verified newest,
 * as it is the work:
 * its last failures, with **Check N again** (`CheckHeldSection`) once there
 * is a secret to check with. Failures that hold nothing are history, at the
 * foot; a failures read that failed is said there too, rather than look
 * like nothing failed. **Check N again** reviews before it sends, and is
 * kept alive (`h.keepAlive`) wherever it is drawn, and drawn on its own
 * when the failures are not, so a run and its tally outlive the held
 * count falling to none. The held count is the sender's, never test
 * events' (`SourceSetup.senderHeld`). In report mode, the lines that hold
 * failures instead. A source
 * that does not verify is told what to add to the config file, and the
 * command that applies it: verification is routing, and this screen never
 * changes it.
 *
 * What only setting up needs folds away, with a control that stays:
 * **Send test event** (`TestEventSection`), offered once an event can be
 * signed, and the secret's form behind **Manage secret**. A link to
 * `#test-event` or `#secret` opens its section (`Linked.ts`), and nothing
 * more: nothing is sent and no secret is shown.
 *
 * Each fact once: how many are held is the head's standing (and the
 * button's count), how it verifies and in which mode its badges, so the
 * facts beside the sections are only what the head and the lead do not
 * say. The commands that do from `dh` what its buttons do are in one
 * folded `CLI` disclosure at the foot of the screen
 * (`components/CliCommands.ts`).
 *
 * Everything is read from the sources' overview, its newest requests from
 * the requests list narrowed to this source, and the last failures from
 * the same list narrowed to failed. None is copied into the Model: this
 * screen holds nothing of its own, and its sections what a person did in
 * each.
 */
import type { SourceOverview } from "@durablehooks/api/Sources";
import type { RequestListEntry } from "@durablehooks/api/Verdicts";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { DateTime, Schema } from "effect";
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
import { Disclosure, DisclosureSummary } from "#ui/disclosure";
import { Page, PageHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
import { FlowAddress } from "#ui/flow";
import { TextLink } from "#ui/link";
import { InfoTip } from "#ui/tooltip";
import { Step, StepBody, Steps, StepTitle } from "#ui/steps";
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
import { AppRoute, href } from "../../routes.ts";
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
      AppRoute.Connections({ params: { environmentId } }),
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

    const requestHref = (requestId: RequestListEntry["id"]) =>
      href(AppRoute.Request({ params: { environmentId, requestId } }));

    /** Why a request failed, in the signatures context's words. */
    const whyFailed = (request: RequestListEntry) => {
      const verification = request.verification;
      const reason =
        verification === null
          ? undefined
          : Verdict.reasonOf(verification.check);
      return reason === undefined || verification === null
        ? "Not verified"
        : Verdict.reasonText(reason, verification.scheme);
    };

    /**
     * A request of the sender's, as a line that opens it: its mark, what
     * is said of it, and when it came.
     */
    const requestLine = (request: RequestListEntry, text: string) =>
      h.a
        .attrs({
          "data-slot": "newest-from-sender",
          href: requestHref(request.id),
          title: Format.moment(request.receivedAt),
        })
        .class(
          cn(
            "flex min-w-0 items-start gap-2 text-sm text-foreground no-underline hover:underline",
          ),
        )
        .children(
          VerdictMark(h, request.verification, { class: cn("mt-0.5") }),
          h.span
            .class(cn("min-w-0 flex-1"))
            .children(
              text,
              h.span
                .class(cn("text-muted-foreground"))
                .children(` · ${Format.ago(now, request.receivedAt)}`),
            ),
        );

    /**
     * What an open step needs, under its title: the address and where it
     * goes, or the secret's form, with what becomes of every webhook
     * until it is set.
     */
    const stepBody = (source: SourceOverview, step: SourceSetup.Step) => {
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
        case "secret": {
          const alert = SourceSetup.alertOf(source);
          return StepBody(h).children(
            alert?._tag === "Unsecured" &&
              h.p
                .attr("data-slot", "source-alert")
                .class(cn("mt-0.5 text-sm text-destructive"))
                .children(SourceSetup.alertText(source, alert)),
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
        }
        case "verified":
          // Reached once there is a secret to check with.
          return false;
      }
    };

    // No secret yet: the steps, the first undone one open.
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
            h.span.class(cn("flex-1")),
            TextLink(h, { href: verifyingDocs, class: cn("text-xs") }).children(
              "Docs",
            ),
          ),
          CardContent(h).children(
            Steps(h, { label: `Connect ${name}` }).children(
              steps.map((step, index) => {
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
                    !step.done && stepBody(source, step),
                  );
              }),
            ),
          ),
        );

    /**
     * The checks a person can make at the provider, folded: offered where
     * nothing from it verifies, as checks a person connected by sign-in
     * can make too, never as an endpoint to add.
     */
    const senderChecks = (
      source: SourceOverview,
      secret: NonNullable<SourceOverview["secret"]>,
    ) =>
      Disclosure(h, { class: cn("text-sm") })
        .attr("data-slot", "sender-checks")
        .children(
          DisclosureSummary(h).children(
            `Check the endpoint at ${SourceSetup.providerOf(source.verify)}`,
          ),
          h.ul.class(cn("mt-3 flex flex-col gap-2.5 border-l pl-4")).children(
            SourceSetup.senderChecks(source.verify, secret).map((check) =>
              h.li
                .key(check.id)
                .attr("data-check", check.id)
                .class(cn("min-w-0"))
                .children(
                  h.p.class(cn("text-foreground")).children(check.title),
                  check.detail !== undefined &&
                    h.p
                      .class(cn("mt-0.5 text-xs text-muted-foreground"))
                      .children(check.detail),
                ),
            ),
          ),
        );

    /**
     * A secret, and nothing from the sender verified with it yet: waiting
     * is the state, said first, and live. What came before the secret is
     * linked; test events, which never count, are said apart.
     */
    const waitingFor = (
      source: SourceOverview,
      secret: NonNullable<SourceOverview["secret"]>,
      progress: Extract<SourceSetup.Progress, { _tag: "Waiting" }>,
    ) => {
      const provider = SourceSetup.providerOf(source.verify);
      const earlier = progress.earlier;
      return Card(h)
        .attr("data-slot", "source-waiting")
        .children(
          CardHeader(h).children(
            h.span
              .attrs({ role: "status", "aria-live": "polite" })
              .class(cn("flex min-w-0 items-center gap-2"))
              .children(
                Dot(h, { tone: "warning", class: cn("animate-pulse") }),
                CardTitle(h).children(`Waiting for ${provider}`),
              ),
            h.span.class(cn("flex-1")),
            TextLink(h, { href: verifyingDocs, class: cn("text-xs") }).children(
              "Docs",
            ),
          ),
          CardContent(h, { class: cn("flex flex-col gap-3") }).children(
            earlier !== undefined &&
              requestLine(earlier, earlierText(secret, earlier)),
            progress.tests &&
              h.p
                .attr("data-slot", "test-explanation")
                .class(cn("text-sm text-muted-foreground"))
                .children(
                  `Test events check your handler. Send a webhook from ${provider} to finish setup.`,
                ),
            senderChecks(source, secret),
          ),
        );
    };

    /**
     * What the sender's newest says while waiting, when it came before
     * the secret in force: a failure, a success with a secret since
     * replaced (history, never proof of this one), or not checked.
     */
    const earlierText = (
      secret: NonNullable<SourceOverview["secret"]>,
      earlier: RequestListEntry,
    ) => {
      const key = SourceSetup.matchedKey(earlier);
      const before =
        DateTime.toEpochMillis(earlier.receivedAt) <
        DateTime.toEpochMillis(secret.setAt);
      // A success with a secret no longer accepted (its overlap ended, or
      // another ending alike): when it was checked is not inferred.
      return earlier.verification?.status === "failed"
        ? "Failed before this secret was set"
        : earlier.verification?.status === "verified"
          ? before
            ? `Verified with ending ${key ?? "…"}, before this secret was set`
            : `Verified with an older secret ending ${key ?? "…"}`
          : "Not checked";
    };

    /**
     * The sender's newest verified with the secret this one replaced,
     * still accepted: it passes until then and fails after, so the
     * provider is still to be given the new one.
     */
    const onPrevious = (
      source: SourceOverview,
      secret: NonNullable<SourceOverview["secret"]>,
      progress: Extract<SourceSetup.Progress, { _tag: "Previous" }>,
    ) => {
      const provider = SourceSetup.providerOf(source.verify);
      return Card(h)
        .attr("data-slot", "source-previous")
        .children(
          CardHeader(h).children(
            Dot(h, { tone: "warning" }),
            CardTitle(h).children("Signed with the previous secret"),
            h.span.class(cn("flex-1")),
            TextLink(h, { href: verifyingDocs, class: cn("text-xs") }).children(
              "Docs",
            ),
          ),
          CardContent(h, { class: cn("flex flex-col gap-3") }).children(
            requestLine(
              progress.newest,
              `Verified with previous ending ${progress.lastFour}`,
            ),
            h.p
              .attr("data-slot", "previous-until")
              .class(cn("text-sm text-muted-foreground"))
              .children(
                progress.acceptedUntil === undefined
                  ? `Give ${provider} the secret ending ${secret.lastFour}.`
                  : `Accepted until ${Format.moment(progress.acceptedUntil)}. Give ${provider} the secret ending ${secret.lastFour} before then.`,
              ),
            senderChecks(source, secret),
          ),
        );
    };

    /**
     * The sender's newest failed with the secret in force: why, linked to
     * it, the provider's hint, and the way to put it right.
     */
    const rejected = (
      source: SourceOverview,
      secret: NonNullable<SourceOverview["secret"]>,
      progress: Extract<SourceSetup.Progress, { _tag: "Rejected" }>,
    ) => {
      const { newest } = progress;
      const verification = newest.verification;
      const reason =
        verification === null
          ? undefined
          : Verdict.reasonOf(verification.check);
      const hint =
        reason === undefined || verification === null
          ? undefined
          : Verdict.hintOf(reason, verification.scheme);
      return Card(h)
        .attr("data-slot", "source-rejected")
        .children(
          CardHeader(h).children(
            Dot(h, { tone: "destructive" }),
            CardTitle(h).children(
              progress.verifiedBefore
                ? "Stopped verifying"
                : "Failing verification",
            ),
            h.span.class(cn("flex-1")),
            TextLink(h, { href: verifyingDocs, class: cn("text-xs") }).children(
              "Docs",
            ),
          ),
          CardContent(h, { class: cn("flex flex-col gap-3") }).children(
            requestLine(newest, whyFailed(newest)),
            hint !== undefined &&
              h.p
                .class(cn("text-sm text-muted-foreground"))
                .children(hint.replaceAll("`", "")),
            reason !== undefined &&
              Verdict.secretCouldFix(reason) &&
              h.div.children(
                h.a
                  .class(buttonVariants({ size: "sm" }))
                  .attrs({ href: "#secret", "data-slot": "fix-secret" })
                  .children("Roll secret"),
              ),
            senderChecks(source, secret),
          ),
        );
    };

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

    /**
     * **Check N again**, kept alive wherever it is drawn: inside the
     * failures' card, or on its own when that is not drawn, so a run and
     * what it did outlive the count falling to none. Report mode, and a
     * source that no longer verifies, hold nothing new, but what was held
     * before is still held. With no secret to check them with, every one
     * would fail again: the secret's step comes first.
     */
    const checkHeld = (source: SourceOverview, framed: boolean) => {
      const fromSender = SourceSetup.senderHeld(source);
      return h.keepAlive((s) =>
        CheckHeldSection(s, {
          key: "check-held",
          props: {
            environmentId,
            source: name,
            sender: SourceSetup.providerOf(source.verify),
            held: `${Format.count(fromSender.count)}${fromSender.more ? "+" : ""}`,
            tests: source.heldNow.count > fromSender.count,
            offered:
              (source.verify === null || source.secret !== null) &&
              (source.verify?.mode === "enforce" || source.heldNow.count > 0),
            routingVersion: AsyncResult.isSuccess(h.queries.routing)
              ? h.queries.routing.value.version
              : null,
            recipients: recipientsOf(source),
            framed,
            pushed,
          },
        }),
      );
    };

    // Its last failures, held or delivered anyway, each row marked which.
    // How many are held is the head's standing and the button's, so the
    // title carries no count.
    const held = (source: SourceOverview, shown?: RequestListEntry["id"]) =>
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
          checkHeld(source, false),
          AsyncResult.match(h.queries.failures, {
            onInitial: () => Loading(h, { shape: "table" }),
            onFailure: (failed) => Problem(h, failureOf(failed)),
            onSuccess: ({ value: page }) => {
              // The one the lead already says is not said again.
              const rows = page.items.filter((item) => item.id !== shown);
              return page.items.length === 0
                ? State(h, { title: "Nothing has failed" })
                : rows.length > 0 &&
                    Table(h).children(
                      TableBody(h).children(rows.map(failureRow)),
                    );
            },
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
    /**
     * Where routing sends the source now, by name and whether `dh listen`
     * takes it: `null` while routing cannot be read, so nothing that sends
     * is confirmed on a guess.
     */
    const recipientsOf = (source: SourceOverview) =>
      AsyncResult.isSuccess(h.queries.routing)
        ? source.destinations.map((destination) => ({
            name: destination,
            listen: listeners.has(destination),
          }))
        : null;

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
                        href: `${connections}#destination-${destination}`,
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
      const recent = h.queries.recent;
      const items = AsyncResult.isSuccess(recent)
        ? recent.value.items
        : undefined;
      const newest =
        items === undefined ? undefined : SourceSetup.fromSender(items);
      const progress =
        verify !== null && items !== undefined
          ? SourceSetup.progress(source, items)
          : undefined;
      // What the app answered for the sender's newest is evidence whatever
      // its verdict, once it was delivered: it leads only once verified
      // with the secret in force; otherwise it follows the state that says
      // what its verdict means.
      const delivery =
        newest !== undefined && !newest.held && source.destinations.length > 0
          ? newest
          : undefined;
      const deliveryLeads =
        delivery !== undefined &&
        (verify === null || (progress?._tag === "Verified" && progress.proven));
      // The address goes in its step while that is open, and is said once.
      const addressInStep =
        progress?._tag === "NeedsSecret" && !progress.arrived;
      // Failures sent on purpose are history: the head never says Held
      // or Failing for test events alone.
      const heldTests = SourceSetup.heldOnlyTests(
        source,
        AsyncResult.isSuccess(h.queries.failures)
          ? h.queries.failures.value.items
          : undefined,
      );
      const standing = SourceSetup.standingOnScreen(
        source,
        progress,
        heldTests,
      );
      // What the sender's webhooks hold, or the sender failing now, is
      // the work: it leads.
      const attention =
        (source.heldNow.count > 0 && !heldTests) ||
        progress?._tag === "Rejected";
      // The request the lead names, which the failures do not repeat.
      const shown =
        progress?._tag === "Rejected" ? progress.newest.id : undefined;
      // Failures that hold nothing are history, said only if there are any;
      // with a check configured, a failures read that failed is said too,
      // rather than look like nothing failed.
      const history =
        !attention &&
        ((AsyncResult.isSuccess(h.queries.failures) &&
          h.queries.failures.value.items.length > 0) ||
          (verify !== null && AsyncResult.isFailure(h.queries.failures)));
      const secret = source.secret;
      const lead = () => {
        if (verify === null) {
          return [
            delivery !== undefined &&
              deliveredTo(source, delivery).key("delivered"),
            notVerifying().key("setup"),
          ];
        }
        if (progress === undefined) return false;
        switch (progress._tag) {
          case "NeedsSecret":
            return setup(source, SourceSetup.steps(source, items ?? [])).key(
              "setup",
            );
          case "Waiting":
            return (
              secret !== null &&
              waitingFor(source, secret, progress).key("waiting")
            );
          case "Previous":
            return (
              secret !== null &&
              onPrevious(source, secret, progress).key("previous")
            );
          case "Rejected":
            return (
              secret !== null &&
              rejected(source, secret, progress).key("rejected")
            );
          case "Verified":
            return (
              deliveryLeads &&
              delivery !== undefined &&
              deliveredTo(source, delivery).key("delivered")
            );
        }
      };
      // The sender's newest, delivered, under a state that does not call
      // it verified: what the app answered stays on the screen.
      const deliveredAfterLead =
        verify !== null && !deliveryLeads && delivery !== undefined
          ? deliveredTo(source, delivery).key("delivered")
          : false;
      // The newest from the sender in the facts, where nothing above says
      // it: not while waiting or failing, whose card links it.
      const latestInFacts =
        delivery === undefined &&
        progress?._tag !== "Waiting" &&
        progress?._tag !== "Previous" &&
        progress?._tag !== "Rejected" &&
        progress?._tag !== "NeedsSecret";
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
              (standing.fix !== null || progress !== undefined) &&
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
        // With no secret the steps say what becomes of its webhooks. If
        // they cannot be drawn, because the sender's history could not be
        // read, a banner says it, and leads to the form beside.
        alert?._tag === "Unsecured" &&
          AsyncResult.isFailure(recent) &&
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
        // Keyed, as is everything around it that comes and goes: an
        // element that moved would be drawn anew, its sections with it,
        // and what a person just did in them (a test event's result)
        // would be gone.
        h.div
          .key("columns")
          .class(
            cn("flex items-start gap-4 max-md:flex-col max-md:items-stretch"),
          )
          .children(
            h.div.class(cn("flex min-w-0 flex-1 flex-col gap-4")).children(
              AsyncResult.isFailure(recent) &&
                Problem(h, failureOf(recent)).key("sender-error"),
              // Held ahead of a verified newest: releasing them is the
              // work, and the newest verifying says they may pass now.
              attention &&
                progress?._tag === "Verified" &&
                held(source).key("failures"),
              lead(),
              deliveredAfterLead,
              attention &&
                progress?._tag !== "Verified" &&
                held(source, shown).key("failures"),
              // Neither failures card drawn: the check on its own, so what
              // a run did stays.
              !attention && !history && checkHeld(source, true),
              verify?.mode === "report" &&
                (standing.fix !== null || progress !== undefined) &&
                reportMode(source).key("report"),
              signable(source) &&
                TestEventSection(h, {
                  key: "test-event",
                  props: {
                    environmentId,
                    source: name,
                    verify,
                    recipients: source.destinations.map((destination) => ({
                      name: destination,
                      listen: listeners.has(destination),
                    })),
                    pushed,
                  },
                }),
              history && held(source).key("history"),
              terminal(source),
            ),
            h.div
              .class(
                cn("flex w-88 min-w-0 shrink-0 flex-col gap-4 max-md:w-full"),
              )
              .children(
                facts(source, latestInFacts),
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
        BreadcrumbLink(h, { href: connections }).children("Connections"),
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
