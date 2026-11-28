/**
 * Where `dh login` sends a person: they compare the code with the one in
 * their terminal, and approve or deny it. Approving gives the waiting CLI
 * a session of its own.
 *
 * It is shown only to someone who is signed in. The dashboard's root shows
 * the way in first, and comes back here once they are.
 */
import {
  Command,
  Component,
  Head,
  Router,
  UiSchema,
  type View,
} from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Button, buttonVariants } from "#ui/button";
import {
  Centered,
  CenteredActions,
  CenteredMark,
  CenteredNote,
  CenteredText,
  CenteredTitle,
} from "#ui/centered";
import { inputVariants } from "#ui/input";
import { UserCode } from "#ui/secret";
import { field } from "../../domain/Form.ts";
import { normalize, pretty } from "../../domain/DeviceCode.ts";
import { ReviewCode, Trouble, troubleWith } from "../../queries/ReviewCode.ts";
import { AppRoute, href } from "../../routes.ts";
import { SignIn } from "../../services/SignIn.ts";

const DeviceRoute = AppRoute.subset(["Device"]);

const Decision = Schema.Literals(["approve", "deny"]);

export const DevicePageMessage = UiSchema.TaggedEnum({
  SubmittedCode: { code: Schema.String },
  ClickedDecision: { decision: Decision },
  SucceededDecide: { decision: Decision },
  FailedDecide: { trouble: Trouble },
});

export class Decide extends Command.Service<Decide>()("device/Decide", {
  args: { code: Schema.String, decision: Decision },
  success: DevicePageMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return ({ code, decision }) =>
        signIn.decide(code, decision).pipe(
          Effect.match({
            onSuccess: () => DevicePageMessage.SucceededDecide({ decision }),
            onFailure: (error) =>
              DevicePageMessage.FailedDecide({ trouble: troubleWith(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}

const Outcome = UiSchema.TaggedEnum({
  Undecided: {},
  Decided: { decision: Decision },
  Failed: { trouble: Trouble },
});

export const DevicePageNoDeps = Html.component({
  name: "DevicePage",
  props: Schema.Struct({
    route: DeviceRoute,
    /** The account that would be signed in on the CLI. */
    email: Schema.String,
  }),
  model: Schema.Struct({ outcome: Outcome }),
  message: DevicePageMessage,
  restore: false,
  queries: {
    review: {
      query: ReviewCode,
      args: ({ props }) => {
        const code = normalize(props.route.search.user_code ?? "");
        return code === "" ? undefined : { code };
      },
    },
  },
}).make({
  init: () => ({ outcome: Outcome.Undecided() }),
  update: {
    SubmittedCode: ($, { code }) => {
      const entered = normalize(code);
      return entered === ""
        ? $.model
        : $.run(
            Router.replace(
              AppRoute,
              AppRoute.Device({ search: { user_code: entered } }),
            ).pipe(Command.asNoop),
          );
    },
    ClickedDecision: ($, { decision }) =>
      $.run(
        Decide.make({
          code: normalize($.props.route.search.user_code ?? ""),
          decision,
        }),
      ),
    SucceededDecide: ($, { decision }) =>
      $.evolve({ outcome: Outcome.Decided({ decision }) }),
    FailedDecide: ($, { trouble }) =>
      $.evolve({ outcome: Outcome.Failed({ trouble }) }),
  },
  head: () => [Head.title("Sign in the CLI")],
  view: (h, model) => {
    const code = normalize(h.props.route.search.user_code ?? "");
    const busy = h.isRunning(Decide);

    const box = (
      title: string,
      text: View.Input<typeof DevicePageMessage.Type>,
      ...rest: ReadonlyArray<View.Input<typeof DevicePageMessage.Type>>
    ) =>
      Centered(h).children(
        CenteredMark(h),
        CenteredTitle(h).children(title),
        CenteredText(h).children(text),
        ...rest,
      );

    /** A link that looks like the column's one button. */
    const link = (to: string, label: string) =>
      h.a
        .class(
          buttonVariants({
            variant: "outline",
            size: "lg",
            class: cn("w-full"),
          }),
        )
        .attr("href", to)
        .children(label);

    const trouble = ({ title, text }: Trouble) =>
      box(title, text, link(href(AppRoute.Device()), "Enter another code"));

    if (code === "") {
      return box(
        "Enter the code from your terminal",
        "dh login prints a code and waits for it to be approved here.",
        h.form
          .class(cn("flex flex-col gap-2.5"))
          .on("submit", ({ entries }) =>
            DevicePageMessage.SubmittedCode({
              code: field(entries, "code"),
            }),
          )
          .children(
            h.input
              .class(
                inputVariants({
                  size: "lg",
                  class: cn("text-center font-mono tracking-widest uppercase"),
                }),
              )
              .attrs({
                name: "code",
                type: "text",
                placeholder: "ABCD-EFGH",
                "aria-label": "Code",
                autocomplete: "off",
                autocapitalize: "characters",
                spellcheck: "false",
                required: "",
              }),
            Button(h, {
              size: "lg",
              class: cn("w-full"),
              props: { type: "submit" },
            }).children("Continue"),
          ),
      );
    }

    if (model.outcome._tag === "Failed") {
      return trouble(model.outcome.trouble);
    }
    if (model.outcome._tag === "Decided") {
      return model.outcome.decision === "approve"
        ? box(
            "The CLI is signed in",
            "You can close this page and go back to your terminal.",
            link(href(AppRoute.Home()), "Open the dashboard"),
          )
        : box(
            "The CLI was not signed in",
            "Nothing was given access. You can close this page.",
          );
    }

    return AsyncResult.match(h.queries.review, {
      onInitial: () => box("Checking the code…", pretty(code)),
      onFailure: () =>
        trouble({
          title: "Durablehooks could not be reached",
          text: "Check your connection, then reload this page.",
        }),
      onSuccess: ({ value: review }) =>
        review._tag === "Refused"
          ? trouble(review.trouble)
          : box(
              "Sign in the CLI?",
              [
                "A terminal is asking to sign in as ",
                h.b
                  .class(cn("font-medium text-foreground"))
                  .children(h.props.email),
                ". Approve only if this is the code it shows:",
              ],
              UserCode(h, { class: cn("mb-5") }).children(pretty(code)),
              CenteredActions(h).children(
                Button(h, {
                  size: "lg",
                  props: { disabled: busy },
                  onPress: DevicePageMessage.ClickedDecision({
                    decision: "approve",
                  }),
                }).children("Approve"),
                Button(h, {
                  variant: "outline",
                  size: "lg",
                  props: { disabled: busy },
                  onPress: DevicePageMessage.ClickedDecision({
                    decision: "deny",
                  }),
                }).children("Deny"),
              ),
              CenteredNote(h).children(
                "Approving gives that terminal the same access you have, until it runs dh logout.",
              ),
            ),
    });
  },
});

export const DevicePage = DevicePageNoDeps.pipe(
  Component.provide([ReviewCode.layer, Decide.layer]),
);
