/**
 * **Send test event**, on a source's screen (docs/signatures.md, "What a
 * person does"): one of the provider's events, built here in the browser
 * from its fixture (`@durablehooks/fixtures`), with fresh identifiers and
 * times, or a body the person writes, sent to the environment, which signs
 * it with the source's own secret and receives it as any webhook, marked
 * as a test. A fault makes it fail its check on purpose: tampered, stale,
 * unsigned, wrong secret.
 *
 * What is sent is one explicit choice, the Model's: **Built-in event**
 * (the selected fixture, or the sample for a provider with none) or
 * **Custom body**. Only the chosen one is read when the form is sent: a
 * body typed and then left for an event stays in its field, hidden and
 * disabled, and is never sent, and a custom body left empty is refused,
 * never replaced by a sample. A custom body goes as JSON with no
 * provider headers (`dh trigger -d` and **Edit and send** keep an event's
 * headers). What is typed stays in the field: never in the Model, a
 * message or a Command's arguments as plain text, all of which the
 * devtools show, and the section is never restored with the page.
 *
 * Beside the button, before anything is sent, is what sending does: the
 * destinations it is delivered to by name (or none, when routing sends
 * it nowhere), held instead with a fault under `enforce`, delivered anyway
 * under `report`, and that its deliveries are real, marked as a test. A
 * fault is said to fail only where it must (`failsCheck`): tampering
 * changes the body, which only an HMAC signs, so under a token or basic
 * authentication it passes and is delivered, and the line says so rather
 * than promise it is held. A fault chosen and then no longer offered
 * (routing stopped verifying while the form was open) is not sent: the
 * form refuses that send and clears it.
 * The answer is shown as a request's page shows a verdict: its mark, the
 * sentence, why it failed when it did, and the check step by step, with a
 * link to the request. A fault that changed nothing says so. It carries
 * the Test mark, as its row does everywhere: signed with the source's own
 * secret, it passes whatever the provider was given, so it never stands
 * for a webhook from the provider.
 *
 * The source's screen draws this only once the event can be signed: a
 * verifying source with no secret would send it unsigned, to fail. A
 * source that does not verify takes no fault (there is no check to fail),
 * and `stale` only a scheme that signs a time.
 *
 * It is folded until it is asked for: its head, **Send test event**,
 * opens it, as does a link to `#test-event` (`Linked.ts`), where a
 * provider's sign-in lands. Whether it is open is the Model's, so a link
 * can open it; opening it sends nothing. Folded, it keeps what came back.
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

/** Whether a fault, by its name, is one the form offers the source now. */
const offered = (verify: SourceVerify | null, fault: string): boolean =>
  faultsFor(verify).some((choice) => choice.fault === fault);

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

/** The body of a custom test event: redacted wherever it travels. */
const CustomBody = Schema.Redacted(Schema.String);

/**
 * What a person chose to send: one of the provider's events (or the
 * sample, `sampleEvent`), or a body of their own.
 */
export const Payload = Schema.Union([
  Schema.TaggedStruct("Event", { event: Schema.String }),
  Schema.TaggedStruct("Custom", { body: CustomBody }),
]);
export type Payload = typeof Payload.Type;

/** Which kind of payload the form sends, as the Model keeps the choice. */
export const PayloadKind = Schema.Literals(["event", "custom"]);
export type PayloadKind = typeof PayloadKind.Type;

export const TestEventSectionMessage = UiSchema.TaggedEnum({
  SubmittedTestEvent: { payload: Payload, fault: Schema.String },
  SucceededSendTestEvent: {
    event: Schema.String,
    received: TestEventReceived,
  },
  FailedSendTestEvent: { message: Schema.String },
  ToggledTestEvent: { open: Schema.Boolean },
  LinkedTestEvent: {},
  ChosePayload: { kind: PayloadKind },
  ChoseFault: { fault: Schema.String },
  EditedPayload: {},
});

const decodeSource = Schema.decodeUnknownEffect(SourceName);

/** The small sample `dh trigger` sends a source with no events of its own. */
export const sampleBody = (source: string, at: DateTime.Utc): string =>
  JSON.stringify({
    type: "durablehooks.test",
    source,
    sentAt: DateTime.formatIso(at),
  });

/** The headers a custom body is sent with: JSON, and nothing a provider adds. */
export const customHeaders = { "content-type": "application/json" } as const;

/**
 * Builds what is sent: the provider's fixture of `event`, with fresh
 * identifiers, or the sample; a custom body as it was typed, with
 * `customHeaders`. Exported so what reaches the API can be checked.
 */
export const buildPayload = Effect.fn("TestEventSection.buildPayload")(
  function* (options: {
    readonly source: string;
    readonly provider: string | null;
    readonly payload: Payload;
  }) {
    const { payload, provider, source } = options;
    if (payload._tag === "Custom") {
      return {
        headers: { ...customHeaders },
        body: Redacted.value(payload.body),
      };
    }
    const fixture =
      provider === null
        ? Option.none()
        : Fixtures.find(provider, payload.event);
    if (Option.isSome(fixture)) {
      const built = yield* Fixtures.build(fixture.value);
      return { headers: { ...built.headers }, body: built.body };
    }
    return {
      headers: { ...customHeaders },
      body: sampleBody(source, yield* DateTime.now),
    };
  },
);

/**
 * Builds the event and sends it: the service signs it and receives it.
 * The request it makes is read again on the screens, pushed while the
 * page is Live, and otherwise by what this invalidates.
 */
export class SendTestEvent extends Command.Service<SendTestEvent>()(
  "sources/SendTestEvent",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.String,
      provider: Schema.NullOr(Schema.String),
      payload: Payload,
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
      return ({ environmentId, source, provider, payload, fault }) =>
        Effect.gen(function* () {
          const name = yield* decodeSource(source);
          const built = yield* buildPayload({ source, provider, payload });
          return yield* api.sources.test({
            params: { environmentId, source: name },
            payload: { ...built, ...(fault === null ? {} : { fault }) },
          });
        }).pipe(
          Effect.provide(SecureRandom.layerWebCrypto),
          Effect.match({
            onSuccess: (received) =>
              TestEventSectionMessage.SucceededSendTestEvent({
                event: payload._tag === "Custom" ? "custom" : payload.event,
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

/** A destination a test event would reach, and whether `dh listen` takes it. */
export const Recipient = Schema.Struct({
  name: Schema.String,
  listen: Schema.Boolean,
});
export type Recipient = typeof Recipient.Type;

/**
 * Whether a fault is sure to make the source's check fail: `tampered`
 * changes the body after signing, which only an HMAC signs (its settings
 * must sign the body), so a token or basic authentication, or a pattern
 * this does not know, may pass it. The others always fail: no signature,
 * one made with a random secret, or a timestamp past the tolerance (only
 * offered where there is one).
 */
export const failsCheck = (verify: SourceVerify, fault: Fault): boolean =>
  fault !== "tampered" || verify.pattern === "hmac";

/**
 * What sending does, said before it is sent: where it is delivered, by
 * name, or why it goes nowhere. A fault sure to fail is held under
 * `enforce`, delivered anyway under `report`; one that may pass
 * (`failsCheck`) is said to be delivered, never promised held, with
 * `passes` so the line can say why.
 */
export const consequence = (options: {
  readonly recipients: ReadonlyArray<Recipient>;
  readonly verify: SourceVerify | null;
  readonly fault: Fault | null;
}):
  | {
      readonly _tag: "Delivers";
      readonly anyway: boolean;
      readonly passes: boolean;
    }
  | { readonly _tag: "Held" }
  | { readonly _tag: "Nowhere" } => {
  const { recipients, verify, fault } = options;
  const fails = verify !== null && fault !== null && failsCheck(verify, fault);
  if (verify !== null && fails && verify.mode === "enforce") {
    return { _tag: "Held" };
  }
  if (recipients.length === 0) return { _tag: "Nowhere" };
  return {
    _tag: "Delivers",
    anyway: fails,
    passes: verify !== null && fault !== null && !fails,
  };
};

/** A recipient as the line names it: `app via dh listen`. */
export const recipientName = (recipient: Recipient): string =>
  recipient.listen ? `${recipient.name} via dh listen` : recipient.name;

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

/** The classes of one choice in a segmented row of radios. */
const segment = cn(
  "inline-flex h-7 cursor-pointer items-center rounded-xs px-2.5 text-xs whitespace-nowrap text-muted-foreground",
  "transition-colors duration-150 hover:text-foreground",
  "has-checked:bg-accent has-checked:font-medium has-checked:text-foreground",
  "has-focus-visible:outline-2 has-focus-visible:outline-ring",
);

/** The classes of a segmented row of radios. */
const segments = cn(
  "inline-flex flex-wrap gap-0.5 rounded-md border bg-card p-0.5",
);

export const TestEventSectionNoDeps = Html.component({
  name: "TestEventSection",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    source: Schema.String,
    verify: Schema.NullOr(SourceVerify),
    /** Where routing sends the source's webhooks now, by name. */
    recipients: Schema.Array(Recipient),
    /** The page is Live: what a test event changes is pushed to it. */
    pushed: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** Unfolded: by its head, or by a link to `#test-event`. */
    open: Schema.Boolean,
    /** What the form sends: a built-in event, or a body of one's own. */
    payload: PayloadKind,
    /** The fault chosen, by its name; `""` for none. */
    fault: Schema.String,
    /** The last event sent and what became of it, until another is sent. */
    sent: Schema.NullOr(
      Schema.Struct({ event: Schema.String, received: TestEventReceived }),
    ),
    error: Schema.NullOr(Schema.String),
  }),
  message: TestEventSectionMessage,
  restore: false,
}).make({
  init: () => ({
    open: false,
    payload: "event" as const,
    fault: "",
    sent: null,
    error: null,
  }),
  subscriptions: () => [
    linked("test-event", TestEventSectionMessage.LinkedTestEvent()),
  ],
  update: {
    ToggledTestEvent: ($, { open }) => $.evolve({ open }),
    LinkedTestEvent: ($) => $.evolve({ open: true }),
    ChosePayload: ($, { kind }) =>
      $.evolve({ payload: kind, sent: null, error: null }),
    ChoseFault: ($, { fault }) => $.evolve({ fault, sent: null, error: null }),
    EditedPayload: ($) => $.evolve({ sent: null, error: null }),
    SubmittedTestEvent: ($, { payload, fault }) => {
      // Sent only as chosen: a form drawn for the other choice, or with
      // another fault, is not what the person sees now.
      const kind = payload._tag === "Custom" ? "custom" : "event";
      if (kind !== $.model.payload || fault !== $.model.fault) {
        return $.evolve({});
      }
      // A fault no longer offered (routing changed while the form was
      // open) is neither sent nor quietly dropped: the send is refused.
      if (fault !== "" && !offered($.props.verify, fault)) {
        return $.evolve({
          fault: "",
          error:
            "That fault no longer applies. Check the form, then send again.",
        });
      }
      if (
        payload._tag === "Custom" &&
        Redacted.value(payload.body).trim() === ""
      ) {
        return $.evolve({ error: "Enter a body, or choose a built-in event." });
      }
      return $.evolve({ error: null, sent: null }).run(
        SendTestEvent.make({
          environmentId: $.props.environmentId,
          source: $.props.source,
          provider: providerOf($.props.verify) ?? null,
          payload,
          fault: isFault(fault) ? fault : null,
          pushed: $.props.pushed,
        }),
      );
    },
    SucceededSendTestEvent: ($, { event, received }) =>
      $.evolve({ sent: { event, received }, error: null }),
    FailedSendTestEvent: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const { environmentId, verify, recipients } = h.props;
    const provider = providerOf(verify);
    const fixtures =
      provider === undefined ? [] : Fixtures.forProvider(provider);
    const faults = faultsFor(verify);
    const sending = h.isRunning(SendTestEvent);
    const custom = model.payload === "custom";
    // The fault as the form offers it now: one routing has since taken
    // away is drawn as none, and refused if sent.
    const chosen =
      model.fault !== "" && isFault(model.fault) && offered(verify, model.fault)
        ? model.fault
        : null;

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
            .attr("data-slot", "test-sent-as")
            .class(cn("mt-0.5 text-xs text-muted-foreground"))
            .children(
              sent.event === "custom"
                ? "Custom body"
                : Code(h).children(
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

    // What sending does, said before it is sent and beside the button:
    // where it goes by name, or that it goes nowhere, and that what is
    // delivered is real.
    const outcome = consequence({ recipients, verify, fault: chosen });
    const effects = h.div
      .attrs({ "data-slot": "test-consequence", id: "test-consequence" })
      .class(cn("flex flex-col gap-0.5 text-sm"))
      .children(
        h.p
          .class(cn("min-w-0"))
          .children(
            outcome._tag === "Held"
              ? [
                  h.span.class(cn("font-medium")).children("Held"),
                  h.span
                    .class(cn("text-muted-foreground"))
                    .children(" · fails verification, delivered nowhere"),
                ]
              : outcome._tag === "Nowhere"
                ? [
                    h.span.class(cn("font-medium")).children("Not routed"),
                    h.span
                      .class(cn("text-muted-foreground"))
                      .children(" · stored, delivered nowhere"),
                  ]
                : [
                    h.span
                      .class(cn("text-muted-foreground"))
                      .children(
                        outcome.anyway
                          ? "Fails verification, delivered anyway to "
                          : "Delivers to ",
                      ),
                    h.span
                      .attr("data-slot", "test-recipients")
                      .class(cn("font-medium wrap-anywhere"))
                      .children(recipients.map(recipientName).join(", ")),
                  ],
          ),
        outcome._tag === "Delivers" &&
          outcome.passes &&
          verify !== null &&
          Hint(h, { class: cn("mt-0") })
            .attr("data-slot", "test-fault-passes")
            .children(
              `${Verdict.schemeTitle(verify.scheme)} does not sign the body, so a tampered event still passes`,
            ),
        outcome._tag === "Delivers" &&
          Hint(h, { class: cn("mt-0") }).children(
            "Your app receives it as a real webhook, with x-durablehooks-test: true",
          ),
      );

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
            // Only what was chosen is read: a body left in its hidden
            // field is never sent with an event.
            .on("submit", ({ entries }) =>
              TestEventSectionMessage.SubmittedTestEvent({
                payload: custom
                  ? {
                      _tag: "Custom",
                      body: Redacted.make(field(entries, "body")),
                    }
                  : {
                      _tag: "Event",
                      event: field(entries, "event") || sampleEvent,
                    },
                fault: model.fault,
              }),
            )
            .children(
              // What is sent, as one choice, said by its name.
              h.fieldset
                .attr("disabled", sending ? "" : undefined)
                .key("payload")
                .attr("data-slot", "test-payload")
                .children(
                  h.legend
                    .class(cn("mb-1.5 text-sm font-medium"))
                    .children("Payload"),
                  h.div.class(segments).children(
                    (["event", "custom"] as const).map((kind) =>
                      h.label
                        .key(kind)
                        .class(segment)
                        .children(
                          h.input
                            .class(cn("sr-only"))
                            .attrs({
                              type: "radio",
                              name: "payload",
                              value: kind,
                            })
                            .checked(model.payload === kind)
                            .on("change", () =>
                              TestEventSectionMessage.ChosePayload({ kind }),
                            ),
                          kind === "custom"
                            ? "Custom body"
                            : fixtures.length > 0
                              ? "Built-in event"
                              : "Sample",
                        ),
                    ),
                  ),
                ),
              // Both fields are always drawn, the one not chosen hidden and
              // disabled: the form never changes shape, so what was typed
              // in the body is there on coming back, and is never sent.
              fixtures.length > 0 &&
                Label(h, { class: cn("max-w-130") })
                  .key("event")
                  .attrs({ hidden: custom ? "" : undefined })
                  .children(
                    "Event",
                    h.select
                      .on("change", () =>
                        TestEventSectionMessage.EditedPayload(),
                      )
                      .class(inputVariants())
                      .attrs({
                        name: "event",
                        disabled: custom || sending ? "" : undefined,
                      })
                      .children(
                        fixtures.map((fixture) =>
                          h.option
                            .key(fixture.event)
                            .attr("value", fixture.event)
                            .children(
                              `${fixture.event}: ${fixture.description}`,
                            ),
                        ),
                      ),
                  ),
              h.label
                .key("custom-body")
                .attrs({
                  "data-slot": "custom-body",
                  hidden: custom ? undefined : "",
                })
                .class(cn("flex min-w-0 flex-col gap-1.5 text-sm font-medium"))
                .children(
                  "Body",
                  h.textarea
                    .on("input", () => TestEventSectionMessage.EditedPayload())
                    .class(
                      inputVariants({
                        class: cn("h-auto min-h-24 py-2 font-mono text-xs"),
                      }),
                    )
                    .attrs({
                      name: "body",
                      rows: "5",
                      spellcheck: "false",
                      autocomplete: "off",
                      placeholder: '{"type": "…"}',
                      required: custom ? "" : undefined,
                      disabled: custom && !sending ? undefined : "",
                    }),
                ),
              // The faults as one segmented row of radios, each a name; what
              // it does is its tooltip.
              faults.length > 0 &&
                h.fieldset
                  .attr("disabled", sending ? "" : undefined)
                  .key("fault")
                  .children(
                    h.legend
                      .class(cn("mb-1.5 text-sm font-medium"))
                      .children("Fault"),
                    h.div.class(segments).children(
                      [noFault, ...faults].map((choice) =>
                        h.label
                          .key(choice.fault === "" ? "none" : choice.fault)
                          .attr("title", choice.text)
                          .class(segment)
                          .children(
                            h.input
                              .class(cn("sr-only"))
                              .attrs({
                                type: "radio",
                                name: "fault",
                                value: choice.fault,
                              })
                              .checked((chosen ?? "") === choice.fault)
                              .on("change", () =>
                                TestEventSectionMessage.ChoseFault({
                                  fault: choice.fault,
                                }),
                              ),
                            choice.label,
                          ),
                      ),
                    ),
                  ),
              h.div
                .key("send")
                .class(cn("flex flex-col gap-3 border-t pt-4"))
                .children(
                  effects,
                  h.div.class(cn("flex flex-wrap items-center gap-2")).children(
                    Button(h, {
                      loading: sending,
                      props: { type: "submit" },
                    })
                      .attr("aria-describedby", "test-consequence")
                      .children(sending ? "Sending…" : "Send test event"),
                    // How it is signed, said on asking.
                    InfoTip(h, {
                      key: "how",
                      props: {
                        text:
                          verify === null
                            ? "Sent unsigned, as this source checks no signature"
                            : "Signed with this source's secret, so it checks your handler, not the provider's setup",
                        label: "How a test event is signed",
                      },
                    }),
                  ),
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
