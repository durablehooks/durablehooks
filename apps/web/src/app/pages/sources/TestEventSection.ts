/**
 * **Send test event**, on a source's screen (docs/signatures.md, "What a
 * person does"): one of the provider's events, built here in the browser
 * from its fixture (`@durablehooks/fixtures`), with fresh identifiers and
 * times, and sent to the environment, which signs it with the source's own
 * secret and receives it as any webhook, marked as a test. A fault makes
 * it fail its check on purpose: tampered, stale, unsigned, wrong secret.
 *
 * The form is an event, a fault as a row of names (what each does is its
 * tooltip) and the button; how it is signed, and the header its
 * deliveries carry, are the title's tooltip. The answer is shown as a
 * request's page shows a verdict: its mark, the sentence, why it failed
 * when it did, and the check step by step, with a link to the request. A
 * fault that changed nothing says so; one that failed as asked needs no
 * word beyond the mark. It carries the Test mark, as its row does
 * everywhere: signed with the source's own secret, it passes whatever the
 * provider was given, so it never stands for a webhook from the provider.
 *
 * The source's screen draws this only once the event can be signed: a
 * verifying source with no secret would send it unsigned, to fail.
 *
 * A source whose provider has no fixtures is sent the small sample `dh
 * trigger` sends. A source that does not verify takes no fault (there is
 * no check to fail), and `stale` only a scheme that signs a time.
 *
 * It is folded until it is asked for: its head, **Send test event**,
 * opens it, as does a link to `#test-event` (`Linked.ts`), where a
 * provider's sign-in lands. Whether it is open is the Model's, so a link
 * can open it; folded, it keeps what came back, and nothing is sent
 * until its button is pressed. A custom body is folded inside it again,
 * as few need one.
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
import { DateTime, Effect, Layer, Option, Redacted, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { cn } from "#lib/cn";
import { Button, buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Disclosure, DisclosureSummary } from "#ui/disclosure";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";
import { InfoTip } from "#ui/tooltip";
import {
  CheckSteps,
  Reason,
  TestMark,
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
import { linked } from "./Linked.ts";

/** What the event choice is when the provider has no fixtures. */
export const sampleEvent = "sample";

/**
 * Each fault, as the form offers it: its name, and what it does in a
 * fragment, which the name's tooltip says.
 */
export const faultChoices: ReadonlyArray<{
  readonly fault: Fault;
  readonly label: string;
  readonly text: string;
}> = [
  {
    fault: "tampered",
    label: "Tampered",
    text: "Body changed after signing",
  },
  {
    fault: "stale",
    label: "Stale",
    text: "Signed twice the tolerance before it is sent",
  },
  {
    fault: "unsigned",
    label: "Unsigned",
    text: "Sent with no signature",
  },
  {
    fault: "wrong-secret",
    label: "Wrong secret",
    text: "Signed with a random secret",
  },
];

/** The choice of no fault: the event signed to pass. */
export const noFault = {
  fault: "",
  label: "None",
  text: "Signed as the provider signs, with the source's secret",
} as const;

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

/**
 * The command that sends a test event from a terminal: the provider's
 * first event, or the sample. The source's screen puts it in its one
 * `CLI` disclosure, with the others, rather than under the form.
 */
export const triggerCommand = (
  target: SignatureCommands.Target,
  source: string,
  verify: SourceVerify | null,
): string => {
  const provider = providerOf(verify);
  return provider === undefined
    ? SignatureCommands.trigger(target, source)
    : SignatureCommands.trigger(
        target,
        source,
        Fixtures.forProvider(provider)[0]?.event,
      );
};

/** The provider whose events a source is offered: the preset it verifies as. */
export const providerOf = (verify: SourceVerify | null): string | undefined => {
  const preset = verify?.preset?.name;
  return preset !== undefined && Fixtures.forProvider(preset).length > 0
    ? preset
    : undefined;
};

const customBody = Schema.optionalKey(Schema.Redacted(Schema.String));
export const TestEventSectionMessage = UiSchema.TaggedEnum({
  SubmittedTestEvent: {
    body: customBody,
    event: Schema.String,
    fault: Schema.String,
  },
  SucceededSendTestEvent: {
    event: Schema.String,
    received: TestEventReceived,
  },
  FailedSendTestEvent: { message: Schema.String },
  ToggledTestEvent: { open: Schema.Boolean },
  LinkedTestEvent: {},
});

const decodeSource = Schema.decodeUnknownEffect(SourceName);

/** The small sample `dh trigger` sends a source with no events of its own. */
export const sampleBody = (source: string, at: DateTime.Utc): string =>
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
      body: customBody,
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
      return ({ environmentId, source, provider, event, fault, body }) =>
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
              body: body === undefined ? built.body : Redacted.value(body),
              headers: { ...built.headers },
              ...(fault === null ? {} : { fault }),
            },
          });
        }).pipe(
          Effect.provide(SecureRandom.layerWebCrypto),
          Effect.match({
            onSuccess: (received) =>
              TestEventSectionMessage.SucceededSendTestEvent({
                event: body === undefined ? event : "custom",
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

/**
 * What the result's first line says: that it was sent, and how many
 * deliveries it was given. Its verdict is the mark beside it, so a held
 * one says no more.
 */
export const resultTitle = (received: TestEventReceived): string => {
  if (received.held) {
    return "Test event sent";
  }
  const count = received.deliveries.length;
  return `Test event sent · ${count === 0 ? "not routed" : count === 1 ? "1 delivery" : `${count} deliveries`}`;
};

/**
 * What a fault came to, where it is not what was asked for: one that
 * changed nothing. A fault that made the check fail says nothing more
 * than the verdict's mark.
 */
export const faultText = (received: TestEventReceived): string | null => {
  const { fault, verification } = received;
  if (fault === null) {
    return null;
  }
  if (verification === null) {
    return `Fault ${fault} changed nothing: this source does not verify.`;
  }
  return verification.status === "verified"
    ? `Still verified: ${Verdict.schemeTitle(verification.scheme)} does not check for ${fault}.`
    : null;
};

export const TestEventSectionNoDeps = Html.component({
  name: "TestEventSection",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    source: Schema.String,
    verify: Schema.NullOr(SourceVerify),
    /** The page is Live: what a test event changes is pushed to it. */
    pushed: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** Unfolded: by its head, or by a link to `#test-event`. */
    open: Schema.Boolean,
    /** The last event sent and what became of it, until another is sent. */
    sent: Schema.NullOr(
      Schema.Struct({ event: Schema.String, received: TestEventReceived }),
    ),
    error: Schema.NullOr(Schema.String),
  }),
  message: TestEventSectionMessage,
  restore: false,
}).make({
  init: () => ({ open: false, sent: null, error: null }),
  subscriptions: () => [
    linked("test-event", TestEventSectionMessage.LinkedTestEvent()),
  ],
  update: {
    ToggledTestEvent: ($, { open }) => $.evolve({ open }),
    LinkedTestEvent: ($) => $.evolve({ open: true }),
    SubmittedTestEvent: ($, { event, fault, body }) =>
      $.evolve({ error: null }).run(
        SendTestEvent.make({
          environmentId: $.props.environmentId,
          source: $.props.source,
          provider: providerOf($.props.verify) ?? null,
          event,
          ...(body === undefined ? {} : { body }),
          fault: isFault(fault) ? fault : null,
          pushed: $.props.pushed,
        }),
      ),
    SucceededSendTestEvent: ($, { event, received }) =>
      $.evolve({ sent: { event, received }, error: null }),
    FailedSendTestEvent: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const { environmentId, verify } = h.props;
    const provider = providerOf(verify);
    const fixtures =
      provider === undefined ? [] : Fixtures.forProvider(provider);
    const faults = faultsFor(verify);
    const sending = h.isRunning(SendTestEvent);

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
            // Signed here with the source's own secret: it passing says
            // nothing of what the provider was given.
            TestMark(h),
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

    // Its head is the line that opens it; what came back is said in the
    // head too, so a folded section still shows the last result.
    return Disclosure(h, { variant: "card" })
      .attrs({ id: "test-event", "data-slot": "send-test-event" })
      .open(model.open)
      .on("toggle", ({ open }) =>
        TestEventSectionMessage.ToggledTestEvent({ open }),
      )
      .children(
        DisclosureSummary(h, { variant: "card" })
          .attr("data-slot", "test-event-toggle")
          .children(
            h.h2.class(cn("text-sm font-semibold")).children("Send test event"),
            h.span.class(cn("flex-1")),
            model.sent !== null &&
              !model.open &&
              h.span
                .class(cn("inline-flex items-center gap-1.5 text-xs"))
                .children(
                  VerdictMark(h, model.sent.received.verification),
                  TestMark(h),
                ),
          ),
        h.div.class(cn("p-4")).children(
          h.form
            .attr("data-slot", "test-event-form")
            .class(cn("flex flex-col gap-4"))
            .on("submit", ({ entries }) =>
              TestEventSectionMessage.SubmittedTestEvent({
                event: field(entries, "event") || sampleEvent,
                fault: field(entries, "fault"),
                ...(field(entries, "body") === ""
                  ? {}
                  : { body: Redacted.make(field(entries, "body")) }),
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
              // Few need their own body: folded, and read only when it is
              // filled in. The browser keeps whether it is open.
              Disclosure(h)
                .attr("data-slot", "custom-body")
                .children(
                  DisclosureSummary(h).children("Custom body"),
                  Label(h, { class: cn("mt-2") }).children(
                    h.span.class(cn("sr-only")).children("Custom body"),
                    h.textarea
                      .class(
                        inputVariants({
                          class: cn("h-auto min-h-18 py-2 font-mono text-xs"),
                        }),
                      )
                      .attrs({
                        name: "body",
                        rows: "3",
                        spellcheck: "false",
                        autocomplete: "off",
                        placeholder: fixtures.length
                          ? "Leave blank to use the selected event"
                          : "Leave blank to send a sample",
                      }),
                  ),
                ),
              // The faults as one segmented row of radios, each a name; what
              // it does is its tooltip.
              faults.length > 0 &&
                h.fieldset.children(
                  h.legend
                    .class(cn("mb-1.5 text-sm font-medium"))
                    .children("Fault"),
                  h.div
                    .class(
                      cn(
                        "inline-flex flex-wrap gap-0.5 rounded-md border bg-card p-0.5",
                      ),
                    )
                    .children(
                      [noFault, ...faults].map((choice) =>
                        h.label
                          .key(choice.fault === "" ? "none" : choice.fault)
                          .attr("title", choice.text)
                          .class(
                            cn(
                              "inline-flex h-7 cursor-pointer items-center rounded-xs px-2.5 text-xs whitespace-nowrap text-muted-foreground",
                              "transition-colors duration-150 hover:text-foreground",
                              "has-checked:bg-accent has-checked:font-medium has-checked:text-foreground",
                              "has-focus-visible:outline-2 has-focus-visible:outline-ring",
                            ),
                          )
                          .children(
                            h.input.class(cn("sr-only")).attrs({
                              type: "radio",
                              name: "fault",
                              value: choice.fault,
                              checked: choice.fault === "" ? "" : undefined,
                            }),
                            choice.label,
                          ),
                      ),
                    ),
                ),
              h.div
                .class(cn("flex flex-wrap items-center gap-x-3 gap-y-1"))
                .children(
                  Button(h, {
                    loading: sending,
                    props: { type: "submit" },
                  }).children(sending ? "Sending…" : "Send test event"),
                  // Its deliveries are real: said where it is sent.
                  Hint(h, { class: cn("mt-0") }).children(
                    "Delivered to connected destinations",
                  ),
                  // How it is sent, said only on asking.
                  InfoTip(h, {
                    key: "how",
                    props: {
                      text:
                        verify === null
                          ? "Sent unsigned; its deliveries carry x-durablehooks-test: true and can cause real changes"
                          : "Signed with this source's secret, so it checks your handler, not the provider's setup; its deliveries carry x-durablehooks-test: true and can cause real changes",
                      label: "How a test event is sent",
                    },
                  }),
                ),
            ),
          model.error !== null &&
            Hint(h, { tone: "destructive", class: cn("mt-2") })
              .attr("role", "alert")
              .children(model.error),
          model.sent !== null && result(model.sent),
        ),
      );
  },
});

export const TestEventSection = TestEventSectionNoDeps.pipe(
  Component.provide(SendTestEvent.layer),
);
