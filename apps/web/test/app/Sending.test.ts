/** Check consent, privacy and recovery on the two outgoing forms. */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Effect, Redacted } from "effect";
import {
  SendingMessage,
  SendingNoDeps,
  SubmitSending,
} from "../../src/app/pages/requests/Sending.ts";
import { environmentId, requestId } from "./fixtures.ts";

const props = {
  manage: false,
  environmentId,
  environment: "production",
  pushed: false,
  subscribers: [{ name: "acme.billing", events: ["invoice.paid"] }],
};
const form = Locator.attr("data-slot", "sending-form");
for (const publish of [false, true]) {
  const action = publish ? "Send event" : "Add subscriber";
  it.effect(action + " requires confirmation and keeps contents private", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SendingNoDeps, {
        ...props,
        manage: !publish,
      });
      s.click(HtmlLocator.role("button", { name: action }));
      const value = publish
        ? '{"amount":4200}'
        : "https://customer.example.com/events";
      const entries: Array<readonly [string, string]> = [
        ["recipient", "acme"],
        ["type", "invoice.paid"],
        [publish ? "id" : "endpoint", publish ? "inv_42" : "billing"],
        [publish ? "data" : "url", value],
      ];
      s.fire(form, "submit", { entries }).expectNone();
      s.expect(HtmlLocator.role("alert")).toExist();
      s.fire(form, "submit", {
        entries: [...entries, ["confirmed", "yes"]],
      }).expectExact(SubmitSending);
      expect(JSON.stringify(s.pending[0]?.command.args)).not.toContain(
        publish ? "4200" : value,
      );
      s.resolve(
        SubmitSending,
        SendingMessage.Saved({
          request: publish ? requestId(3) : null,
          message: "Accepted",
        }),
      );
      s.expect(form).toBeAbsent();
      if (publish)
        s.expect(
          HtmlLocator.role("link", { name: "View event" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests?origin=outgoing&request=${requestId(3)}`,
        );
    }),
  );
}
it.effect(
  "an uncertain publication leaves the form open for a safe retry",
  () =>
    Effect.gen(function* () {
      const s = yield* Story.make(SendingNoDeps, props);
      s.send(SendingMessage.Open({ publish: true }));
      s.send(
        SendingMessage.Submit({
          draft: {
            recipient: "acme",
            type: "invoice.paid",
            name: "inv_42",
            publish: true,
            content: Redacted.make("{}"),
          },
        }),
      ).expectExact(SubmitSending);
      s.resolve(
        SubmitSending,
        SendingMessage.Failed({ message: "Retry with the same ID." }),
      );
      expect(s.model).toMatchObject({
        mode: "publish",
        error: "Retry with the same ID.",
      });
    }),
);

it.effect(
  "an ambiguous send retains the generated key when the same form is retried",
  () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SendingNoDeps, props);
      s.click(HtmlLocator.role("button", { name: "Send event" }));
      const entries = [
        ["data", "{}"],
        ["confirmed", "yes"],
      ] as const;
      s.fire(form, "submit", { entries }).expectExact(SubmitSending);
      s.resolve(
        SubmitSending,
        SendingMessage.Failed({ message: "Uncertain", generated: "evt-42" }),
      );
      s.fire(form, "submit", { entries }).expectExact(SubmitSending);
      expect(s.pending[0]?.command.args).toMatchObject({
        draft: { name: "evt-42", type: "invoice.paid", recipient: "acme" },
      });
      s.resolve(
        SubmitSending,
        SendingMessage.Saved({ message: "Accepted", request: requestId(4) }),
      );
    }),
);

it.effect(
  "a sandbox draft opens for review without a destination or permission to send",
  () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(SendingNoDeps, {
        ...props,
        manage: true,
        draft: "invoice.paid",
        subscribers: [],
      });
      scene.expect(form).toExist();
      expect(scene.pending).toHaveLength(0);
      scene
        .fire(form, "submit", {
          entries: [
            ["recipient", "Acme"],
            ["type", "invoice.paid"],
            ["url", "https://customer.example.com/events"],
          ],
        })
        .expectNone();
      scene.expect(HtmlLocator.role("alert")).toExist();
    }),
);
