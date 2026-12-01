/**
 * **Send test event**, on a source's screen (docs/signatures.md, "What a
 * person does"): one of the provider's events, built here in the browser
 * from its fixture (`@durablehooks/fixtures`), with fresh identifiers and
 * times, and sent to the environment, which signs it with the source's own
 * secret and receives it as any webhook, marked as a test. A fault makes
 * it fail its check on purpose: tampered, stale, unsigned, wrong secret.
 *
 * The answer is shown as a request's page shows a verdict: the sentence,
 * why it failed when it did, and the check step by step, with a link to
 * the request. A failure that was asked for says so.
 *
 * A source whose provider has no fixtures is sent the small sample `dh
 * trigger` sends. A source that does not verify takes no fault (there is
 * no check to fail), and `stale` only a scheme that signs a time.
 *
 * The form is read when it is sent, as every form here is; what came back
 * is kept until another is sent, and is not worth restoring with the page.
 */
import { SourceVerify } from "@durablehooks/api/Sources";
import { TestEventReceived } from "@durablehooks/api/TestEvents";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { Fault } from "@durablehooks/signatures/domain/Fault";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { cn } from "#lib/cn";
import { Button, buttonVariants } from "#ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "#ui/card";
import { Code } from "#ui/code";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";
import { Copyable } from "../../components/Copyable.ts";
import {
  CheckSteps,
  Reason,
  VerdictMark,
} from "../../components/Verification.ts";
import { field } from "../../domain/Form.ts";
import * as SignatureCommands from "../../domain/SignatureCommands.ts";
import * as Verdict from "../../domain/Verdict.ts";
import {
  DeliveriesTag,
  unlessPushed,
  VerificationTag,
} from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

/** What the event choice is when the provider has no fixtures. */
export const sampleEvent = "sample";

/** Each fault, as the form offers it. */
export const faultChoices: ReadonlyArray<{
  readonly fault: Fault;
  readonly label: string;
  readonly text: string;
}> = [
  {
    fault: "tampered",
    label: "Tampered",
    text: "Its body is changed after it is signed, as a proxy that rewrites one would.",
  },
  {
    fault: "stale",
    label: "Stale",
    text: "Signed twice the tolerance before it is sent, as a copy sent again later is.",
  },
  {
    fault: "unsigned",
    label: "Unsigned",
    text: "Sent with no signature at all.",
  },
  {
    fault: "wrong-secret",
    label: "Wrong secret",
    text: "Signed with a random secret, not the source's.",
  },
];

const isFault = Schema.is(Fault);

/** The faults a source can be sent: none when it does not verify. */
export const faultsFor = (
  verify: SourceVerify | null,
): ReadonlyArray<(typeof faultChoices)[number]> =>
  verify === null
    ? []
    : faultChoices.filter(
        (choice) =>
          choice.fault !== "stale" || verify.toleranceSeconds !== null,
      );

/** The provider whose events a source is offered: the preset it verifies as. */
export const providerOf = (verify: SourceVerify | null): string | undefined => {
  const preset = verify?.preset?.name;
  return preset !== undefined && Fixtures.forProvider(preset).length > 0
    ? preset
    : undefined;
};

export const TestEventSectionMessage = UiSchema.TaggedEnum({
  SubmittedTestEvent: { event: Schema.String, fault: Schema.String },
  SucceededSendTestEvent: {
    event: Schema.String,
    received: TestEventReceived,
  },
  FailedSendTestEvent: { message: Schema.String },
});

const decodeSource = Schema.decodeUnknownEffect(SourceName);

/** The small sample `dh trigger` sends a source with no events of its own. */
const sampleBody = (source: string, at: DateTime.Utc): string =>
  JSON.stringify({
    type: "durablehooks.test",
    source,
    sentAt: DateTime.formatIso(at),
  });

/**
 * Builds the event (a fixture of `provider`'s, with fresh identifiers, or
 * the sample) and sends it: the service signs it and receives it. The
 * request it makes is read again on the screens, pushed while the page is
 * Live, and otherwise by what this invalidates.
 */
export class SendTestEvent extends Command.Service<SendTestEvent>()(
  "sources/SendTestEvent",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.String,
      provider: Schema.NullOr(Schema.String),
      event: Schema.String,
      fault: Schema.NullOr(Fault),
      /** The page is Live: what this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: TestEventSectionMessage,
    invalidates: ({ pushed }) =>
      unlessPushed(pushed, [DeliveriesTag, VerificationTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, source, provider, event, fault }) =>
        Effect.gen(function* () {
          const name = yield* decodeSource(source);
          const fixture =
            provider === null ? Option.none() : Fixtures.find(provider, event);
          const built = Option.isSome(fixture)
            ? yield* Fixtures.build(fixture.value)
            : {
                headers: { "content-type": "application/json" },
                body: sampleBody(source, yield* DateTime.now),
              };
          return yield* api.sources.test({
            params: { environmentId, source: name },
            payload: {
              body: built.body,
              headers: { ...built.headers },
              ...(fault === null ? {} : { fault }),
            },
          });
        }).pipe(
          Effect.provide(SecureRandom.layerWebCrypto),
          Effect.match({
            onSuccess: (received) =>
              TestEventSectionMessage.SucceededSendTestEvent({
                event,
                received,
              }),
            onFailure: (error) =>
              TestEventSectionMessage.FailedSendTestEvent({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** What the result's first line says. */
export const resultTitle = (received: TestEventReceived): string => {
  const deliveries =
    received.deliveries.length === 1
      ? "1 delivery"
      : `${received.deliveries.length} deliveries`;
  if (received.held) {
    return "Received, and held: not delivered";
  }
  if (received.verification === null) {
    return `Received, not checked, with ${deliveries}`;
  }
  return received.verification.status === "verified"
    ? `Received, verified, with ${deliveries}`
    : `Received, failed verification, and delivered anyway with ${deliveries}`;
};

/** What a fault that was asked for came to, if one was. */
export const faultText = (received: TestEventReceived): string | null => {
  const { fault, verification } = received;
  if (fault === null) {
    return null;
  }
  if (verification === null) {
    return `Sent with the fault ${fault}, which changed nothing: the source does not verify.`;
  }
  return verification.status === "verified"
    ? `Sent with the fault ${fault}, and still verified: what ${Verdict.schemeTitle(verification.scheme)} checks does not cover that.`
    : `Sent with the fault ${fault}, so this is the failure that was asked for.`;
};

export const TestEventSectionNoDeps = Html.component({
  name: "TestEventSection",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    source: Schema.String,
    verify: Schema.NullOr(SourceVerify),
    /** Whether the stack runs with sign-in off: its commands say `--local`. */
    local: Schema.Boolean,
    /** The page is Live: what a test event changes is pushed to it. */
    pushed: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** The last event sent and what became of it, until another is sent. */
    sent: Schema.NullOr(
      Schema.Struct({ event: Schema.String, received: TestEventReceived }),
    ),
    error: Schema.NullOr(Schema.String),
  }),
  message: TestEventSectionMessage,
  restore: false,
}).make({
  init: () => ({ sent: null, error: null }),
  update: {
    SubmittedTestEvent: ($, { event, fault }) =>
      $.evolve({ error: null }).run(
        SendTestEvent.make({
          environmentId: $.props.environmentId,
          source: $.props.source,
          provider: providerOf($.props.verify) ?? null,
          event,
          fault: isFault(fault) ? fault : null,
          pushed: $.props.pushed,
        }),
      ),
    SucceededSendTestEvent: ($, { event, received }) =>
      $.evolve({ sent: { event, received }, error: null }),
    FailedSendTestEvent: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const { environmentId, source, verify, local } = h.props;
    const provider = providerOf(verify);
    const fixtures =
      provider === undefined ? [] : Fixtures.forProvider(provider);
    const faults = faultsFor(verify);
    const sending = h.isRunning(SendTestEvent);
    const target = { signIn: !local, environmentId };

    const result = (sent: {
      readonly event: string;
      readonly received: TestEventReceived;
    }) => {
      const { received } = sent;
      const verification = received.verification;
      const reason =
        verification === null
          ? undefined
          : Verdict.reasonOf(verification.check);
      const asked = faultText(received);
      return h.div
        .attrs({ "data-slot": "test-result", role: "status" })
        .class(cn("mt-5 border-t pt-4"))
        .children(
          h.div.class(cn("flex flex-wrap items-center gap-2")).children(
            h.strong.class(cn("font-medium")).children(resultTitle(received)),
            VerdictMark(h, verification),
            h.span.class(cn("flex-1")),
            h.a
              .class(buttonVariants({ variant: "outline", size: "sm" }))
              .attr(
                "href",
                href(
                  AppRoute.Request({
                    params: { environmentId, requestId: received.id },
                  }),
                ),
              )
              .children("Open the request"),
          ),
          h.p
            .class(cn("mt-0.5 text-xs text-muted-foreground"))
            .children(
              Code(h).children(
                sent.event === sampleEvent ? "sample" : sent.event,
              ),
              " as ",
              Code(h).children(received.id),
            ),
          verification !== null &&
            h.p.class(cn("mt-3")).children(Verdict.headline(verification)),
          asked !== null &&
            h.p.class(cn("mt-1 text-muted-foreground")).children(asked),
          reason !== undefined &&
            verification !== null &&
            received.fault === null &&
            Reason(h, reason, verification.scheme, {
              class: cn("mt-3"),
              // Only a held one is checked again; one in report mode was delivered.
              held: received.held,
            }),
          verification !== null &&
            CheckSteps(h, verification.check, { class: cn("mt-4") }),
        );
    };

    return Card(h)
      .attr("data-slot", "send-test-event")
      .children(
        CardHeader(h).children(CardTitle(h).children("Send test event")),
        CardContent(h).children(
          h.p
            .class(cn("max-w-2xl text-muted-foreground"))
            .children(
              verify === null
                ? "A small sample event, received as any webhook from this source is, marked as a test. The source does not verify, so it is sent unsigned, and nothing is checked."
                : provider === undefined
                  ? "A small sample event, signed with this source's own secret as its scheme signs, and received as any webhook, marked as a test."
                  : `One of ${verify?.preset?.title ?? provider}'s events, built with fresh identifiers, signed with this source's own secret as ${verify?.preset?.title ?? provider} signs, and received as any webhook, marked as a test. Nothing needs setting up at ${verify?.preset?.title ?? provider}.`,
            ),
          h.p
            .class(cn("mt-1.5 max-w-2xl text-muted-foreground"))
            .children(
              "Its deliveries carry x-durablehooks-test: true, so your code can refuse it or treat it apart.",
            ),
          h.form
            .attr("data-slot", "test-event-form")
            .class(cn("mt-4 flex flex-col gap-4"))
            .on("submit", ({ entries }) =>
              TestEventSectionMessage.SubmittedTestEvent({
                event: field(entries, "event") || sampleEvent,
                fault: field(entries, "fault"),
              }),
            )
            .children(
              fixtures.length > 0 &&
                Label(h, { class: cn("max-w-130") }).children(
                  "Event",
                  h.select
                    .class(inputVariants())
                    .attr("name", "event")
                    .children(
                      fixtures.map((fixture) =>
                        h.option
                          .key(fixture.event)
                          .attr("value", fixture.event)
                          .children(`${fixture.event}: ${fixture.description}`),
                      ),
                    ),
                ),
              faults.length > 0 &&
                h.fieldset.children(
                  h.legend
                    .class(cn("mb-1.5 text-sm font-medium"))
                    .children("Make it fail?"),
                  h.div
                    .class(cn("grid grid-cols-2 gap-1.5 max-sm:grid-cols-1"))
                    .children(
                      [
                        {
                          fault: "",
                          label: "No: sign it to pass",
                          text: "Signed as the provider signs, with the source's secret.",
                        },
                        ...faults,
                      ].map((choice) =>
                        h.label
                          .key(choice.fault === "" ? "none" : choice.fault)
                          .class(
                            cn(
                              "flex cursor-pointer items-start gap-2.5 rounded-md border bg-card px-3 py-2.5",
                              "has-checked:border-foreground/45 has-checked:bg-accent",
                            ),
                          )
                          .children(
                            h.input
                              .class(cn("mt-0.5 accent-foreground"))
                              .attrs({
                                type: "radio",
                                name: "fault",
                                value: choice.fault,
                                checked: choice.fault === "" ? "" : undefined,
                              }),
                            h.span
                              .class(cn("min-w-0"))
                              .children(
                                h.span
                                  .class(cn("block font-medium"))
                                  .children(choice.label),
                                h.span
                                  .class(
                                    cn("block text-xs text-muted-foreground"),
                                  )
                                  .children(choice.text),
                              ),
                          ),
                      ),
                    ),
                ),
              h.div.children(
                Button(h, {
                  loading: sending,
                  props: { type: "submit" },
                }).children(sending ? "Sending…" : "Send test event"),
              ),
            ),
          model.error !== null &&
            Hint(h, { tone: "destructive", class: cn("mt-2") })
              .attr("role", "alert")
              .children(model.error),
          model.sent !== null && result(model.sent),
          h.p
            .class(cn("mt-5 text-xs text-muted-foreground"))
            .children("From the terminal:"),
          Copyable(h, {
            key: "trigger",
            text:
              provider === undefined
                ? SignatureCommands.trigger(target, source)
                : SignatureCommands.trigger(target, source, fixtures[0]?.event),
            label: "Copy the command that sends a test event",
          }),
        ),
      );
  },
});

export const TestEventSection = TestEventSectionNoDeps.pipe(
  Component.provide(SendTestEvent.layer),
);
