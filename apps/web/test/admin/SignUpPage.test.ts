/**
 * The Sign-up screen: what it shows of each allowed address, and what
 * adding and removing one ask for. It is given the list its query would
 * have had, and sent what an operator would do.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { SignUpMailing } from "@durablehooks/api/AdminApi";
import { Effect } from "effect";
import {
  AllowAddress,
  allowedNotice,
  DisallowAddress,
  InviteAgain,
  mailAgainRefusal,
  SignUpPageMessage,
  SignUpPageNoDeps,
} from "../../src/admin/pages/signup/SignUpPage.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import { added, both, configured, now, rowWith } from "./fixtures.ts";

const props = { now };
const mailOff = new SignUpMailing({ mail: false, open: false });
const mailOn = new SignUpMailing({ mail: true, open: false });
const openToAnyone = new SignUpMailing({ mail: true, open: true });

describe("SignUpPage", () => {
  it.effect(
    "marks the deployment's addresses, and says who added the others",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignUpPageNoDeps, props);
        s.loaded("mailing", mailOff);
        s.loaded("addresses", [added, both, configured]);

        s.expect(HtmlLocator.role("row")).toHaveCount(4);
        s.expect(Locator.text("Deployment")).toHaveCount(2);
        // Who added it and when, each in its column.
        s.expect(rowWith("mara@example.test")).toHaveText(
          /mara@example\.test.*operator@example\.test.*2h ago.*Remove/,
        );
        // Only an operator's own addition can be taken back here.
        s.expect(
          HtmlLocator.role("button", { name: "Remove mara@example.test" }),
        ).toExist();
        s.expect(
          HtmlLocator.role("button", { name: "Remove founder@example.test" }),
        ).toBeAbsent();
        s.expect(
          HtmlLocator.role("button", { name: "Remove both@example.test" }),
        ).toBeAbsent();
        // Its Deployment badge says why: nothing beside it says it again.
        s.expect(Locator.text("Set by deploy")).toBeAbsent();
      }),
  );

  it.effect("adds an address, with a reason if one was given", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SignUpPageNoDeps, props);
      story.loaded("mailing", mailOff);
      story.loaded("addresses", [configured]);
      story
        .send(
          SignUpPageMessage.SubmittedAllowForm({
            email: "  new@example.test ",
            reason: "Starts on Monday",
          }),
        )
        .expectExact(AllowAddress);
      expect(story.pending[0]?.command.args).toEqual({
        email: "new@example.test",
        reason: "Starts on Monday",
      });
      story.resolve(
        AllowAddress,
        SignUpPageMessage.SucceededAllowAddress({
          email: "new@example.test",
          mail: null,
        }),
      );

      expect(story.model.allowed).toBe(1);
      expect(story.model.notice).toEqual({
        tone: "success",
        text: "new@example.test added",
      });
    }),
  );

  it.effect("refuses what is not an address, without asking the API", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SignUpPageNoDeps, props);
      story.loaded("mailing", mailOff);
      story.loaded("addresses", []);
      story.send(
        SignUpPageMessage.SubmittedAllowForm({ email: "not an address" }),
      );

      expect(story.model.allowError).toMatch(/one email address/);
      story.expectNone();
    }),
  );

  it.effect("sends the form as it was filled in, and shows a refusal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignUpPageNoDeps, props);
      s.loaded("mailing", mailOff);
      s.loaded("addresses", []);
      s.expect(Locator.text("Nobody may sign up")).toExist();

      s.fire(Locator.attr("data-slot", "allow-form"), "submit", {
        entries: [
          ["email", "new@example.test"],
          ["reason", "   "],
        ],
      }).expectExact(AllowAddress);
      // A reason of nothing but spaces is no reason.
      expect(s.pending[0]?.command.args).toEqual({ email: "new@example.test" });
      s.resolve(
        AllowAddress,
        SignUpPageMessage.FailedAllowAddress({
          message: "The service could not be reached. Try again.",
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "The service could not be reached. Try again.",
      );
    }),
  );

  it.effect("removes an address only once the operator has confirmed", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SignUpPageNoDeps, props);
      story.loaded("mailing", mailOff);
      story.loaded("addresses", [added]);
      story.send(
        SignUpPageMessage.ClickedRemove({ email: "mara@example.test" }),
      );
      expect(story.model.removing).toBe("mara@example.test");
      story.expectNone();

      story.send(SignUpPageMessage.CancelledRemove());
      expect(story.model.removing).toBeNull();

      story
        .send(SignUpPageMessage.ClickedRemove({ email: "mara@example.test" }))
        .send(SignUpPageMessage.SubmittedRemoveForm({ reason: "Left" }))
        .expectExact(DisallowAddress);
      expect(story.pending[0]?.command.args).toEqual({
        email: "mara@example.test",
        reason: "Left",
      });
      story.resolve(
        DisallowAddress,
        SignUpPageMessage.SucceededDisallowAddress({
          email: "mara@example.test",
        }),
      );
      expect(story.model.removing).toBeNull();
      expect(story.model.notice?.text).toBe("mara@example.test removed");
    }),
  );

  it.effect(
    "asks before it removes, says an account is not affected, and keeps asking if it fails",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignUpPageNoDeps, props);
        s.loaded("mailing", mailOff);
        s.loaded("addresses", [added]);
        s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();

        s.click(
          HtmlLocator.role("button", { name: "Remove mara@example.test" }),
        ).expectNone();
        s.expect(
          Locator.text("Stop mara@example.test from signing up?"),
        ).toExist();
        // Closed, taking it off is what stops it.
        s.expect(Locator.text("No new account can be made with it")).toExist();
        s.expect(
          HtmlLocator.role("button", { name: "Stop sign-up" }),
        ).toExist();
        s.expect(
          Locator.text("An account already made with it is not affected"),
        ).toExist();

        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", ""]],
        }).expectExact(DisallowAddress);
        expect(s.pending[0]?.command.args).toEqual({
          email: "mara@example.test",
        });
        s.resolve(
          DisallowAddress,
          SignUpPageMessage.FailedDisallowAddress({
            message: "No operator added this address.",
          }),
        );
        s.expect(
          Locator.text("Stop mara@example.test from signing up?"),
        ).toExist();
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "No operator added this address.",
        );
      }),
  );

  it.effect(
    "says sign-up is open to anyone where the deployment opened it, and not that nobody may",
    () =>
      Effect.gen(function* () {
        const open = yield* HtmlScene.make(SignUpPageNoDeps, props);
        open.loaded("mailing", openToAnyone);
        open.loaded("addresses", []);

        open.expect(Locator.text("Open to anyone")).toExist();
        open.expect(Locator.text("Nobody may sign up")).toBeAbsent();
        open.expect(Locator.text("No addresses listed")).toExist();

        const closed = yield* HtmlScene.make(SignUpPageNoDeps, props);
        closed.loaded("mailing", mailOn);
        closed.loaded("addresses", []);

        closed.expect(Locator.text("Open to anyone")).toBeAbsent();
        closed.expect(Locator.text("Nobody may sign up")).toExist();
      }),
  );

  it.effect(
    "where sign-up is open, or it cannot tell, promises no stop when an address is removed",
    () =>
      Effect.gen(function* () {
        const open = yield* HtmlScene.make(SignUpPageNoDeps, props);
        open.loaded("mailing", openToAnyone);
        open.loaded("addresses", [added]);
        open
          .click(
            HtmlLocator.role("button", { name: "Remove mara@example.test" }),
          )
          .expectNone();
        open.expect(Locator.text("Remove mara@example.test?")).toExist();
        open
          .expect(Locator.text("Sign-up is open to anyone, so it can still"))
          .toExist();
        open.expect(Locator.text("from signing up?")).toBeAbsent();
        open
          .expect(Locator.text("No new account can be made with it"))
          .toBeAbsent();
        open
          .expect(
            Locator.text("An account already made with it is not affected"),
          )
          .toExist();
        open
          .fire(Locator.attr("data-slot", "reason-form"), "submit", {
            entries: [["reason", ""]],
          })
          .expectExact(DisallowAddress);
        // It is still removed, as it would be closed.
        open.resolve(
          DisallowAddress,
          SignUpPageMessage.SucceededDisallowAddress({
            email: "mara@example.test",
          }),
        );
        open
          .expect(HtmlLocator.role("status"))
          .toHaveText(/mara@example\.test removed/);

        const unknown = yield* HtmlScene.make(SignUpPageNoDeps, props);
        unknown.loadFailed(
          "mailing",
          new Failure({
            reason: "unreachable",
            message: "The service could not be reached. Try again.",
          }),
        );
        unknown.loaded("addresses", [added]);
        unknown
          .click(
            HtmlLocator.role("button", { name: "Remove mara@example.test" }),
          )
          .expectNone();
        unknown.expect(Locator.text("Remove mara@example.test?")).toExist();
        unknown
          .expect(
            Locator.text("It can still sign up if sign-up is open to anyone"),
          )
          .toExist();
        unknown
          .expect(Locator.text("No new account can be made with it"))
          .toBeAbsent();
        unknown
          .expect(HtmlLocator.role("button", { name: "Stop sign-up" }))
          .toBeAbsent();
      }),
  );

  it.effect("when it cannot tell whether sign-up is open, says neither", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignUpPageNoDeps, props);
      s.loadFailed(
        "mailing",
        new Failure({
          reason: "unreachable",
          message: "The service could not be reached. Try again.",
        }),
      );
      s.loaded("addresses", []);

      s.expect(Locator.text("Open to anyone")).toBeAbsent();
      s.expect(Locator.text("Nobody may sign up")).toBeAbsent();
    }),
  );

  it.effect("says when the list could not be read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignUpPageNoDeps, props);
      s.loaded("mailing", mailOff);
      s.loadFailed(
        "addresses",
        new Failure({
          reason: "unreachable",
          message: "The service could not be reached. Try again.",
        }),
      );

      s.expect(HtmlLocator.role("alert")).toHaveText(
        /This could not be loaded/,
      );
      // The form is still there: adding needs no list.
      s.expect(Locator.attr("data-slot", "allow-form")).toExist();
    }),
  );
  it.effect(
    "with mail off, offers no mail to send again, and says what it always said",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignUpPageNoDeps, props);
        s.loaded("mailing", mailOff);
        s.loaded("addresses", [added, both, configured]);
        s.expect(Locator.text("Send the mail again")).toBeAbsent();
        expect(allowedNotice("new@example.test", null, false)).toEqual({
          tone: "success",
          text: "new@example.test added",
        });
      }),
  );

  it.effect(
    "with mail on, says whether the mail to an address just added went",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(SignUpPageNoDeps, props);
        story.loaded("mailing", mailOn);
        story.loaded("addresses", []);
        story
          .send(
            SignUpPageMessage.SubmittedAllowForm({ email: "new@example.test" }),
          )
          .expectExact(AllowAddress);
        story.resolve(
          AllowAddress,
          SignUpPageMessage.SucceededAllowAddress({
            email: "new@example.test",
            mail: "sent",
          }),
        );
        expect(story.model.notice).toEqual({
          tone: "success",
          text: "new@example.test added · sign-up link mailed",
        });

        expect(allowedNotice("a@example.test", "held", true).text).toMatch(
          /not mailed: three mails this hour already/,
        );
        expect(allowedNotice("a@example.test", "failed", true)).toEqual({
          tone: "warning",
          text: "a@example.test added · the mail failed. Send it again in a moment.",
        });
        expect(allowedNotice("a@example.test", null, true).text).toBe(
          "a@example.test was already added · not mailed",
        );
      }),
  );

  it.effect(
    "with mail on, sends an added address its mail again once the operator has confirmed",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignUpPageNoDeps, props);
        s.loaded("mailing", mailOn);
        s.loaded("addresses", [added, both, configured]);
        // Only what an operator added can be mailed again.
        s.expect(Locator.text("Send the mail again")).toHaveCount(1);
        s.click(
          HtmlLocator.role("button", {
            name: "Send the mail to mara@example.test again",
          }),
        ).expectNone();
        s.expect(Locator.text("Mail mara@example.test again?")).toExist();

        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", "Lost the first one"]],
        }).expectExact(InviteAgain);
        expect(s.pending[0]?.command.args).toEqual({
          email: "mara@example.test",
          reason: "Lost the first one",
        });
        s.resolve(
          InviteAgain,
          SignUpPageMessage.FailedInviteAgain({
            message:
              "This address was already invited a moment ago. Try again in an hour.",
          }),
        );
        // The question stays open, saying why.
        s.expect(Locator.text("Mail mara@example.test again?")).toExist();
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "This address was already invited a moment ago. Try again in an hour.",
        );

        const story = yield* Story.make(SignUpPageNoDeps, props);
        story.loaded("mailing", mailOn);
        story.loaded("addresses", [added]);
        story
          .send(
            SignUpPageMessage.ClickedMailAgain({ email: "mara@example.test" }),
          )
          .send(SignUpPageMessage.SubmittedMailAgainForm({}))
          .expectExact(InviteAgain);
        story.resolve(
          InviteAgain,
          SignUpPageMessage.SucceededInviteAgain({
            email: "mara@example.test",
          }),
        );
        expect(story.model.mailing).toBeNull();
        expect(story.model.notice).toEqual({
          tone: "success",
          text: "Sign-up link mailed to mara@example.test again",
        });
      }),
  );

  it.effect("says plainly why a mail was not sent again", () =>
    Effect.sync(() => {
      expect(
        mailAgainRefusal({
          _tag: "MailOff",
          message: "This deployment sends no mail.",
        }),
      ).toBe("This deployment sends no mail, so there is nothing to send.");
      expect(
        mailAgainRefusal({
          _tag: "MailNotSent",
          reason: "the sender refused it",
        }),
      ).toBe(
        "The mail could not be sent (the sender refused it). Try again in a moment.",
      );
      expect(
        mailAgainRefusal({
          _tag: "InvitedRecently",
          message:
            "This address was already invited a moment ago. Try again in an hour.",
        }),
      ).toBe(
        "This address was already invited a moment ago. Try again in an hour.",
      );
      expect(
        mailAgainRefusal({
          _tag: "AllowedAddressNotFound",
          email: "x@example.test",
          message: "No operator added this address.",
        }),
      ).toBe("No operator added this address.");
    }),
  );
});
