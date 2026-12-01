/**
 * The Secrets key screen: the versions of the key every environment's
 * secrets are encrypted under, as the environment Worker runs with them,
 * and re-encrypting every environment's secrets under the one it seals
 * with, the step of a rotation that only the control plane can take
 * (docs/signatures.md, "The secrets key's life").
 *
 * Each version is shown by its fingerprint, never its key, so whoever runs
 * the service can check the offline copy (`bun run bootstrap:key` prints
 * the same) against the key the Worker read: the same fingerprint is the
 * same key.
 *
 * Re-encrypting asks first, with a reason the log keeps, then walks the
 * directory a page at a time: each page is one request (`ResealSecrets`),
 * and its answer starts the next, so no request does more than a page's
 * work and the screen shows progress as it goes. The pass (its reason,
 * where the next page starts and the totals) is what the operator did, so
 * it is the Model; what the service runs with stays in the query's
 * result. A page that fails stops the pass where it was, to go on from
 * there; leaving the screen stops it after the page in flight, and running
 * it again from the start is harmless.
 */
import {
  OperatorKeyInUse,
  OperatorResealPage,
  type OperatorSecretsKeys,
} from "@durablehooks/api/AdminApi";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Reason } from "@durablehooks/tenancy/domain/OperatorAction";
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { Button } from "#ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "#ui/card";
import { Code } from "#ui/code";
import { Gauge } from "#ui/gauge";
import { TextLink } from "#ui/link";
import { Fact, Facts } from "#ui/list";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import { Dot } from "#ui/status";
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { failureOf, Problem } from "../../components/Problem.ts";
import {
  maxReasonLength,
  ReasonDialog,
} from "../../components/ReasonDialog.ts";
import {
  notAskedWords,
  offlineCopyCommand,
  outcome,
  Pass,
  resumed,
  started,
  stopped,
  withPage,
} from "../../domain/SecretsKey.ts";
import { GetSecretsKeys } from "../../queries/GetSecretsKeys.ts";
import { LogTag, SecretsKeyTag } from "../../queries/tags.ts";
import { environmentHref } from "../../routes.ts";
import { AdminClient } from "../../services/AdminClient.ts";
import * as Failure from "../../services/Failure.ts";

export const SecretsKeyPageMessage = UiSchema.TaggedEnum({
  ClickedReseal: {},
  ClickedRunAgain: {},
  CancelledReseal: {},
  SubmittedResealForm: { reason: Schema.optional(Schema.String) },
  SucceededResealSecrets: { page: OperatorResealPage },
  FailedResealSecrets: { message: Schema.String },
  ClickedContinue: {},
  ClickedRetryKeys: {},
});
type SecretsKeyPageMessage = typeof SecretsKeyPageMessage.Type;

/**
 * Asks one page of environments to re-encrypt their secrets under the
 * sealing version: the first, or the one after `after`. Logged, a page a
 * row, so it invalidates the log.
 */
export class ResealSecrets extends Command.Service<ResealSecrets>()(
  "secretsKey/ResealSecrets",
  {
    args: {
      after: Schema.optional(EnvironmentId),
      reason: Reason,
    },
    success: SecretsKeyPageMessage,
    invalidates: () => [LogTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ after, reason }) =>
        api.secretsKey.reseal({ payload: { after, reason } }).pipe(
          Effect.match({
            onSuccess: (page) =>
              SecretsKeyPageMessage.SucceededResealSecrets({ page }),
            onFailure: (error) =>
              SecretsKeyPageMessage.FailedResealSecrets({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

/** Reads the keys again, after no environment answered. */
export class ReadKeysAgain extends Command.Service<ReadKeysAgain>()(
  "secretsKey/ReadKeysAgain",
  { invalidates: () => [SecretsKeyTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

const isReason = Schema.is(Reason);

const tooLong = `A reason is at most ${maxReasonLength} characters.`;
const missing = "Give a reason. It is kept in the log with every page.";

/** The page that goes on from where a pass is. */
const nextPage = (pass: Pass) =>
  ResealSecrets.make({
    after: pass.after ?? undefined,
    reason: pass.reason,
  });

/** The sealing version, when the keys were read. */
const sealingOf = (
  keys: AsyncResult.AsyncResult<OperatorSecretsKeys, Failure.Failure>,
): number | null =>
  AsyncResult.isSuccess(keys) && keys.value.reading._tag === "Answered"
    ? keys.value.reading.sealing
    : null;

export const SecretsKeyPageNoDeps = Html.component({
  name: "SecretsKeyPage",
  props: Schema.Struct({}),
  model: Schema.Struct({
    /** Whether the question before a pass is open. */
    asking: Schema.Boolean,
    /** What went wrong with the last answer to it. */
    error: Schema.NullOr(Schema.String),
    /** The pass started last, running or ended. */
    pass: Schema.NullOr(Pass),
  }),
  message: SecretsKeyPageMessage,
  // A pass in flight is not running after Back: start from nothing.
  restore: false,
  queries: {
    keys: { query: GetSecretsKeys, args: () => ({}) },
  },
}).make({
  init: () => ({ asking: false, error: null, pass: null }),
  update: {
    ClickedReseal: ($) => $.evolve({ asking: true, error: null }),
    ClickedRunAgain: ($) => $.evolve({ asking: true, error: null }),
    CancelledReseal: ($) => $.evolve({ asking: false, error: null }),
    SubmittedResealForm: ($, { reason }) => {
      if (!$.model.asking || $.model.pass?.running === true) {
        return $.model;
      }
      if (reason === undefined) {
        return $.evolve({ error: missing });
      }
      if (!isReason(reason)) {
        return $.evolve({ error: tooLong });
      }
      const pass = started(reason);
      return $.evolve({ asking: false, error: null, pass }).run(nextPage(pass));
    },
    SucceededResealSecrets: ($, { page }) => {
      const pass = $.model.pass;
      if (pass === null || !pass.running) {
        return $.model;
      }
      const next = withPage(pass, page);
      const step = $.evolve({ pass: next });
      return next.running ? step.run(nextPage(next)) : step;
    },
    FailedResealSecrets: ($, { message }) =>
      $.model.pass === null
        ? $.model
        : $.evolve({ pass: stopped($.model.pass, message) }),
    ClickedContinue: ($) => {
      const pass = $.model.pass;
      if (pass === null || pass.running || pass.finished) {
        return $.model;
      }
      const going = resumed(pass);
      return $.evolve({ pass: going }).run(nextPage(going));
    },
    ClickedRetryKeys: ($) => $.run(ReadKeysAgain.make()),
  },
  head: () => [Head.title("Secrets key")],
  view: (h, model) => {
    const keys = h.queries.keys;
    const sealing = sealingOf(keys);
    const total = AsyncResult.isSuccess(keys) ? keys.value.environments : null;
    const { pass } = model;

    const keyRow = (key: OperatorKeyInUse, sealingVersion: number) =>
      TableRow(h)
        .key(String(key.version))
        .attr("data-version", String(key.version))
        .children(
          TableCell(h, { class: cn("font-medium") }).children(
            `Version ${key.version}`,
          ),
          TableCell(h).children(
            key.version === sealingVersion
              ? Badge(h, { variant: "success" }).children("Seals")
              : Badge(h).children("Reads only"),
          ),
          TableCell(h, { align: "end" }).children(
            key.fingerprint === null
              ? h.span
                  .class(cn("text-destructive"))
                  .attr("data-slot", "unread-key")
                  .children("Could not be read")
              : Code(h, { class: cn("font-mono") })
                  .attr("data-slot", "fingerprint")
                  .children(key.fingerprint),
          ),
        );

    const keysInUse = (read: OperatorSecretsKeys) => {
      const { reading } = read;
      switch (reading._tag) {
        case "NoEnvironment":
          return TableFrame(h).children(
            State(h, {
              title: "No environment to ask yet",
              text: "The keys are read through an environment's object, and the directory has none. Once there is one, they show here.",
            }),
          );
        case "Unanswered":
          return TableFrame(h).children(
            State(h, {
              alert: true,
              title: "No environment answered",
              text: `${reading.asked === 1 ? "One environment was" : `${reading.asked} environments were`} asked; the last: ${notAskedWords(reading.reason).toLowerCase()}. Try again in a moment.`,
              action: Button(h, {
                variant: "outline",
                size: "sm",
                onPress: SecretsKeyPageMessage.ClickedRetryKeys(),
              }).children("Try again"),
            }),
          );
        case "Answered": {
          const unread = reading.keys.filter((key) => key.fingerprint === null);
          return [
            unread.length > 0 &&
              Banner(h, { variant: "destructive", class: cn("items-start") })
                .attr("role", "alert")
                .attr("data-slot", "unread-keys")
                .children(
                  Dot(h, { tone: "destructive", class: cn("mt-1.5") }),
                  h.p
                    .class(cn("min-w-0 flex-1"))
                    .children(
                      `The Worker could not read ${unread.map((key) => `version ${key.version}`).join(" or ")} just now. A secret under it cannot be checked, signed or revealed until it can: check that version's secret in the account's Secrets Store.`,
                    ),
                ),
            TableFrame(h).children(
              Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("Version"),
                    TableHead(h).children("Use"),
                    TableHead(h, { align: "end" }).children("Fingerprint"),
                  ),
                ),
                TableBody(h).children(
                  reading.keys.map((key) => keyRow(key, reading.sealing)),
                ),
              ),
            ),
            h.p
              .class(cn("mt-2 text-xs text-muted-foreground"))
              .attr("data-slot", "asked")
              .children(
                "As the environment Worker read them, asked through ",
                TextLink(h, {
                  href: environmentHref(reading.environmentId),
                  class: cn("font-mono"),
                }).children(reading.environmentId),
                ".",
              ),
          ];
        }
      }
    };

    const progress = (pass: Pass) => {
      const result = outcome(pass, sealing);
      const asked =
        total === null || total < pass.asked
          ? `${Format.count(pass.asked)} environments asked`
          : `${Format.count(pass.asked)} of ${Format.count(total)} environments asked`;
      const title = pass.running
        ? "Re-encrypting…"
        : pass.failure !== null
          ? "Stopped"
          : (result?.title ?? "Done");
      return Card(h)
        .attr("data-slot", "pass")
        .attr("aria-busy", pass.running ? "true" : undefined)
        .children(
          CardHeader(h).children(
            CardTitle(h).children(title),
            h.span.class(cn("flex-1")),
            !pass.running &&
              (pass.failure !== null
                ? Button(h, {
                    size: "sm",
                    onPress: SecretsKeyPageMessage.ClickedContinue(),
                  }).children("Continue")
                : Button(h, {
                    variant: "outline",
                    size: "sm",
                    onPress: SecretsKeyPageMessage.ClickedRunAgain(),
                  }).children("Run again")),
          ),
          CardContent(h, { class: cn("flex flex-col gap-3") }).children(
            h.p
              .class(cn("text-sm text-muted-foreground"))
              .attr("role", "status")
              .attr("data-slot", "progress")
              .children(asked),
            total !== null &&
              total > 0 &&
              Gauge(h, {
                label: "Environments asked",
                share: pass.asked / total,
              }),
            pass.failure !== null &&
              h.p
                .class(cn("text-sm text-destructive"))
                .attr("role", "alert")
                .children(
                  `${pass.failure} Continue goes on from where it stopped; what was done stays done.`,
                ),
            !pass.running &&
              pass.failure === null &&
              result !== null &&
              h.p
                .class(
                  cn(
                    "text-sm",
                    result.tone === "warning"
                      ? "text-foreground"
                      : "text-muted-foreground",
                  ),
                )
                .attr("data-slot", "outcome")
                .children(result.text),
          ),
          Facts(h, { class: cn("mx-4 mb-4") }).children(
            Fact(h, {
              label: "Environments asked",
              value: Format.count(pass.asked),
            }),
            Fact(h, {
              label: "Secrets re-encrypted",
              value: Format.count(pass.resealed),
            }),
            Fact(h, {
              label: "With unreadable secrets",
              value: Format.count(pass.unreadable.length),
            }),
            Fact(h, {
              label: "Not asked",
              value: Format.count(pass.notAsked.length),
            }),
          ),
        );
    };

    const environmentCell = (environmentId: EnvironmentId) =>
      TableCell(h).children(
        TextLink(h, {
          href: environmentHref(environmentId),
          class: cn("font-mono"),
        }).children(environmentId),
      );

    const problems = (pass: Pass) => [
      pass.unreadable.length > 0 &&
        Section(h)
          .attr("data-slot", "unreadable")
          .children(
            SectionHeader(h, {
              title: "Secrets that did not decrypt",
              description:
                "Left as they were. Their version is no longer bound, or they are damaged: bind that version again as reading and run this again, or have the tenant set those secrets anew.",
            }),
            TableFrame(h).children(
              Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("Environment"),
                    TableHead(h, { align: "end" }).children("Secrets"),
                  ),
                ),
                TableBody(h).children(
                  pass.unreadable.map((entry) =>
                    TableRow(h)
                      .key(entry.environmentId)
                      .children(
                        environmentCell(entry.environmentId),
                        TableCell(h, { align: "end" }).children(
                          Format.count(entry.count),
                        ),
                      ),
                  ),
                ),
              ),
            ),
          ),
      pass.notAsked.length > 0 &&
        Section(h)
          .attr("data-slot", "not-asked")
          .children(
            SectionHeader(h, {
              title: "Environments not asked",
              description:
                "Nothing was changed in these. Run it again: asking again may reach them.",
            }),
            TableFrame(h).children(
              Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("Environment"),
                    TableHead(h, { align: "end" }).children("Why"),
                  ),
                ),
                TableBody(h).children(
                  pass.notAsked.map((entry) =>
                    TableRow(h)
                      .key(entry.environmentId)
                      .children(
                        environmentCell(entry.environmentId),
                        TableCell(h, {
                          align: "end",
                          class: cn("text-muted-foreground"),
                        }).children(notAskedWords(entry.reason)),
                      ),
                  ),
                ),
              ),
            ),
          ),
    ];

    const version =
      sealing === null ? "the sealing version" : `version ${sealing}`;

    return Page(h, { width: "readable" }).children(
      PageHeader(h, {
        title: "Secrets key",
        description:
          "The key every environment's secrets are encrypted under, by version, and moving them all to the one that seals.",
      }),
      Section(h)
        .attr("data-slot", "keys")
        .children(
          SectionHeader(h, {
            title: "Keys in use",
            description: `A fingerprint names a key without showing it. Compare it with the one ${offlineCopyCommand} prints for the offline copy: the same fingerprint is the same key.`,
          }),
          AsyncResult.match(keys, {
            onInitial: () => TableFrame(h).children(Loading(h)),
            onFailure: (failed) =>
              TableFrame(h).children(
                Problem(
                  h,
                  failureOf(failed),
                  SecretsKeyPageMessage.ClickedRetryKeys(),
                ),
              ),
            onSuccess: ({ value }) => keysInUse(value),
          }),
        ),
      Section(h)
        .attr("data-slot", "reseal")
        .children(
          SectionHeader(h, {
            title: "Re-encrypt every environment",
            description: `Asks each environment, 25 at a time, to encrypt its stored secrets again under ${version}. Run it once a new version seals, and before an older one is retired. Harmless to repeat.`,
            actions:
              pass === null &&
              Button(h, {
                onPress: SecretsKeyPageMessage.ClickedReseal(),
              }).children("Re-encrypt every environment"),
          }),
          pass === null
            ? TableFrame(h).children(
                State(h, {
                  title: "Not run since this screen opened",
                  text: "What it does is shown here as it goes: environments asked, secrets re-encrypted, and any that could not be done.",
                }),
              )
            : [progress(pass), ...problems(pass)],
        ),
      ReasonDialog(h, {
        key: "reseal",
        open: model.asking,
        title: "Re-encrypt every environment's secrets?",
        description: `Every environment's stored secrets are encrypted again under ${version}, a page of environments at a time, while this screen stays open.`,
        points: [
          "No secret changes: each decrypts to what it was, and its last four, who set it and when stay as they are.",
          "No customer sees anything: nothing is delivered, held or verified differently, and nothing is written to their activity.",
          "Secrets already under it are left alone, so running it again is harmless.",
        ],
        confirm: "Re-encrypt",
        reason: "required",
        busy: pass?.running === true,
        error: model.error,
        onSubmit: (reason) =>
          SecretsKeyPageMessage.SubmittedResealForm({ reason }),
        onCancel: SecretsKeyPageMessage.CancelledReseal(),
      }),
    );
  },
});

export const SecretsKeyPage = SecretsKeyPageNoDeps.pipe(
  Component.provide([
    GetSecretsKeys.layer,
    ResealSecrets.layer,
    ReadKeysAgain.layer,
  ]),
);
