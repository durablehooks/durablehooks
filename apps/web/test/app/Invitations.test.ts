/**
 * Invitations in the dashboard: who is offered the form that invites and
 * which roles it offers, what each answer to sending one says, the
 * question before revoking one; the invited person's screen in each state
 * an invitation can be in, and for an account it is not for; the way in
 * with the address a link named, filled in and fixed. With mail off, none
 * of it is there, and every screen is as it was.
 */
import { describe, expect, test } from "bun:test";
import { SignInMethods } from "@durablehooks/api/Api";
import { it } from "@durablehooks/testing/it";
import {
  InvitationId,
  PendingInvitation,
  ReceivedInvitation,
} from "@durablehooks/tenancy/domain/Invitation";
import { Member } from "@durablehooks/tenancy/domain/Member";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Component, Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene, Story } from "@effect/ui/testing";
import { Effect, Schema } from "effect";
import { AppNoDeps, Identify, RecordPage } from "../../src/app/App.ts";
import { pageOf } from "../../src/app/domain/Analytics.ts";
import {
  ended,
  givable,
  inviterOf,
  roleOf,
  sent,
} from "../../src/app/domain/Invitations.ts";
import { Viewer } from "../../src/app/domain/Viewer.ts";
import {
  AcceptInvitation,
  DeclineInvitation,
  InvitationPage,
  InvitationPageMessage,
  InvitationPageNoDeps,
  SignOutOfInvitation,
} from "../../src/app/pages/invitations/InvitationPage.ts";
import {
  InvitationsSection,
  InvitationsSectionMessage,
  InvitationsSectionNoDeps,
  InviteMember,
  refusal,
  RevokeInvitation,
  SendInvitationAgain,
} from "../../src/app/pages/settings/InvitationsSection.ts";
import { SettingsPageNoDeps } from "../../src/app/pages/settings/SettingsPage.ts";
import {
  SignInForm,
  SignInFormEvents,
  SignInFormNoDeps,
} from "../../src/app/pages/signin/SignInForm.ts";
import {
  invitedReason,
  SignInPageMessage,
  SignInPageNoDeps,
} from "../../src/app/pages/signin/SignInPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import {
  environment,
  environmentId,
  now,
  person,
  signedIn,
  workspace,
} from "./fixtures.ts";

const mailOn = new SignInMethods({ mail: true, passkeys: false });
const mailOff = new SignInMethods({ mail: false, passkeys: false });
const workspaceId = WorkspaceId.make("ws_1");
const invitationId = InvitationId.make("inv_8fK2xQ0vZ1");
const invited = "nia@acme.test";

const member = (userId: string, email: string, role: string) =>
  Schema.decodeUnknownSync(Schema.toCodecJson(Member))({
    userId,
    name: email.split("@")[0],
    email,
    role,
    joinedAt: "2026-11-03T09:00:00.000Z",
  });

const pending = (
  id: string,
  email: string,
  role: "owner" | "admin" | "member" = "member",
) =>
  Schema.decodeUnknownSync(Schema.toCodecJson(PendingInvitation))({
    id,
    email,
    role,
    invitedBy: { userId: "user_1", name: "Mara Lind", email: person.email },
    createdAt: "2026-11-27T11:00:00.000Z",
    expiresAt: "2026-12-04T11:00:00.000Z",
  });

const received = (state: ReceivedInvitation["state"] = "pending") =>
  Schema.decodeUnknownSync(Schema.toCodecJson(ReceivedInvitation))({
    id: invitationId,
    email: invited,
    workspace: { id: "ws_1", name: "Acme" },
    invitedBy: { name: "Mara Lind", email: person.email },
    role: "admin",
    state,
    expiresAt: "2026-12-04T11:00:00.000Z",
  });

describe("invitations in words", () => {
  test("a member's role is read off the members' list, the highest it names", () => {
    const members = [
      member("user_1", "mara@acme.test", "owner"),
      member("user_2", "ad@acme.test", "member, admin"),
      member("user_3", "mo@acme.test", "member"),
      member("user_4", "odd@acme.test", "billing"),
    ];
    expect(roleOf(members, "user_1")).toBe("owner");
    expect(roleOf(members, "user_2")).toBe("admin");
    expect(roleOf(members, "user_3")).toBe("member");
    expect(roleOf(members, "user_4")).toBeUndefined();
    expect(roleOf(members, "user_9")).toBeUndefined();
  });

  test("nobody may give a role above their own", () => {
    expect(givable("owner")).toEqual(["member", "admin", "owner"]);
    expect(givable("admin")).toEqual(["member", "admin"]);
    expect(givable("member")).toEqual(["member"]);
  });

  test("a mail that could not be sent is said as that, with what to do", () => {
    expect(sent(invited, "sent", false)).toEqual({
      tone: "success",
      text: `An invitation was sent to ${invited}. It works for 7 days.`,
    });
    expect(sent(invited, "sent", true).text).toMatch(
      /again\. It works for 7 days from now/,
    );
    expect(sent(invited, "failed", false)).toEqual({
      tone: "warning",
      text: `The invitation to ${invited} stands, but its mail could not be sent. Send it again in a moment.`,
    });
  });

  test("an invitation that can no longer be answered says what to do", () => {
    const inviter = inviterOf({ name: "Mara Lind", email: person.email });
    expect(inviter).toBe("Mara Lind (mara@acme.test)");
    expect(inviterOf({ name: " ", email: person.email })).toBe(person.email);
    expect(ended("expired", "Acme", inviter)).toEqual({
      title: "This invitation has expired",
      text: "An invitation works for 7 days. Ask Mara Lind (mara@acme.test) to send it again.",
    });
    expect(ended("canceled", "Acme", inviter).title).toBe(
      "This invitation was revoked",
    );
    expect(ended("accepted", "Acme", inviter).title).toBe(
      "You have joined Acme",
    );
    expect(ended("rejected", "Acme", inviter).text).toMatch(
      /ask Mara Lind \(mara@acme\.test\) to invite you again/,
    );
  });

  test("each refusal is said in the API's words where it words them", () => {
    expect(
      refusal({
        _tag: "AlreadyMember",
        message:
          "Someone with this address is already a member of the workspace.",
      }),
    ).toBe("Someone with this address is already a member of the workspace.");
    expect(
      refusal({
        _tag: "InvitedRecently",
        message:
          "This address was already invited a moment ago. Try again in an hour.",
      }),
    ).toBe(
      "This address was already invited a moment ago. Try again in an hour.",
    );
    expect(
      refusal({
        _tag: "AddressNotInvitable",
        field: "email",
        message:
          "This is not an address an invitation can be sent to. Check it for a typo.",
      }),
    ).toBe(
      "This is not an address an invitation can be sent to. Check it for a typo.",
    );
    expect(
      refusal({
        _tag: "InvitedMeanwhile",
        message:
          "This address was invited to the workspace while you were inviting it, so yours was not made. Look at the pending invitations, then try again.",
      }),
    ).toMatch(/^This address was invited to the workspace while you were/);
    expect(
      refusal({
        _tag: "TooManyRequests",
        message: "Too many invitations from here. Try again in a minute.",
      }),
    ).toBe("Too many invitations from here. Try again in a minute.");
    expect(
      refusal({
        _tag: "Forbidden",
        message: "You cannot give a role above your own.",
      }),
    ).toBe("You cannot give a role above your own.");
    // Nothing answered: the dashboard's own words.
    expect(refusal(new Error("socket hang up"))).toBe(
      "Durablehooks could not be reached. Try again.",
    );
  });
});

describe("Settings' members, with invitations", () => {
  const production = environment();
  const open = () =>
    HtmlScene.make(SettingsPageNoDeps, {
      route: AppRoute.Settings({
        params: { environmentId },
        search: { section: "members" },
      }),
      now,
      ingest: "https://in.acme.test/in/k3v8q2x9",
      place: {
        workspace: workspace(),
        environment: production,
        environments: [production],
      },
      viewerId: "user_1",
    });

  it.effect("offers an owner or an admin the invitations, with mail on", () =>
    Effect.gen(function* () {
      for (const role of ["owner", "admin"] as const) {
        const s = yield* open();
        s.loaded("methods", mailOn);
        s.loaded("members", [member("user_1", person.email, role)]);
        const [section] = Scene.children(s.view, InvitationsSection);
        expect(section?.props).toEqual({ workspaceId, role, now });
        // The members are still listed, in the section's slot.
        s.expect(Locator.text(person.email)).toExist();
      }
    }),
  );

  it.effect("shows a member the members alone, as before", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("methods", mailOn);
      s.loaded("members", [
        member("user_0", "owner@acme.test", "owner"),
        member("user_1", person.email, "member"),
      ]);
      expect(Scene.children(s.view, InvitationsSection)).toEqual([]);
      s.expect(HtmlLocator.role("row")).toHaveCount(3);
      s.expect(Locator.text("Pending invitations")).toBeAbsent();
    }),
  );

  it.effect("with mail off, shows even an owner the members alone", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("methods", mailOff);
      s.loaded("members", [member("user_1", person.email, "owner")]);
      expect(Scene.children(s.view, InvitationsSection)).toEqual([]);
      s.expect(HtmlLocator.role("row")).toHaveCount(2);
    }),
  );
});

describe("InvitationsSection", () => {
  const props = { workspaceId, role: "admin" as const, now };
  const open = (role: "owner" | "admin" = "admin") =>
    HtmlScene.make(
      InvitationsSectionNoDeps,
      { ...props, role },
      { slots: (h) => ({ members: h.p("The members") }) },
    );

  it.effect(
    "offers only the roles its viewer may give, and places the members between the form and what is pending",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("pending", [pending("inv_1", "ken@acme.test", "admin")]);

        s.expect(Locator.attr("data-slot", "invite-form")).toExist();
        s.expect(HtmlLocator.role("option")).toHaveCount(2);
        s.expect(HtmlLocator.role("option", { name: "Owner" })).toBeAbsent();
        s.expect(Locator.text("The members")).toExist();
        s.expect(Locator.text("ken@acme.test")).toExist();
        s.expect(Locator.text("Admin, invited by Mara Lind")).toExist();
        s.expect(Locator.text("in 7 d")).toExist();
        // Not "sent": an invitation whose mail failed is listed too, and
        // each ends when its own `expiresAt` says.
        s.expect(
          Locator.text(
            "Waiting for an answer. Each ends when its Expires says; Send again mails it and gives it 7 days from then.",
          ),
        ).toExist();
        s.expect(
          HtmlLocator.role("button", {
            name: "Send the invitation to ken@acme.test again",
          }),
        ).toExist();
        s.expect(
          HtmlLocator.role("button", {
            name: "Revoke the invitation to ken@acme.test",
          }),
        ).toExist();

        const owner = yield* open("owner");
        owner.loaded("pending", []);
        owner.expect(HtmlLocator.role("option")).toHaveCount(3);
        owner.expect(Locator.text("No pending invitations")).toExist();
      }),
  );

  it.effect(
    "offers Send again and Revoke only on an invitation whose role its viewer may give",
    () =>
      Effect.gen(function* () {
        const s = yield* open("admin");
        s.loaded("pending", [
          pending("inv_1", "ken@acme.test", "member"),
          pending("inv_2", "boss@acme.test", "owner"),
        ]);

        s.expect(Locator.text("boss@acme.test")).toExist();
        for (const name of [
          "Send the invitation to boss@acme.test again",
          "Revoke the invitation to boss@acme.test",
        ]) {
          s.expect(HtmlLocator.role("button", { name })).toBeAbsent();
        }
        for (const name of [
          "Send the invitation to ken@acme.test again",
          "Revoke the invitation to ken@acme.test",
        ]) {
          s.expect(HtmlLocator.role("button", { name })).toExist();
        }
      }),
  );

  it.effect(
    "invites with the address and role submitted, and says the mail went",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("pending", []);
        s.fire(Locator.attr("data-slot", "invite-form"), "submit", {
          entries: [
            ["email", ` ${invited} `],
            ["role", "admin"],
          ],
        }).expectExact(InviteMember);
        expect(s.pending[0]?.command.args).toEqual({
          workspaceId,
          email: invited,
          role: "admin",
        });
        s.resolve(
          InviteMember,
          InvitationsSectionMessage.SucceededInvite({
            email: invited,
            mail: "sent",
          }),
        );
        s.expect(Locator.attr("data-slot", "invitation-notice")).toHaveText(
          /An invitation was sent to nia@acme\.test\. It works for 7 days\./,
        );
      }),
  );

  it.effect(
    "says when the invitation stands and its mail could not be sent, and sends it again",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(InvitationsSectionNoDeps, props);
        story.loaded("pending", [pending("inv_1", invited)]);
        story
          .send(
            InvitationsSectionMessage.SubmittedInviteForm({
              email: invited,
              role: "member",
            }),
          )
          .expectExact(InviteMember);
        story.resolve(
          InviteMember,
          InvitationsSectionMessage.SucceededInvite({
            email: invited,
            mail: "failed",
          }),
        );
        expect(story.model.notice?.tone).toBe("warning");
        expect(story.model.notice?.text).toMatch(
          /stands, but its mail could not be sent\. Send it again/,
        );
        expect(story.model.invited).toBe(1);

        story
          .send(
            InvitationsSectionMessage.ClickedSendAgain({
              invitationId: InvitationId.make("inv_1"),
            }),
          )
          .expectExact(SendInvitationAgain);
        expect(story.pending[0]?.command.args).toEqual({
          workspaceId,
          invitationId: "inv_1",
        });
        story.resolve(
          SendInvitationAgain,
          InvitationsSectionMessage.SucceededSendAgain({
            email: invited,
            mail: "sent",
          }),
        );
        expect(story.model.notice).toEqual({
          tone: "success",
          text: `The invitation was sent to ${invited} again. It works for 7 days from now.`,
        });

        story
          .send(
            InvitationsSectionMessage.ClickedSendAgain({
              invitationId: InvitationId.make("inv_1"),
            }),
          )
          .expectExact(SendInvitationAgain);
        story.resolve(
          SendInvitationAgain,
          InvitationsSectionMessage.FailedSendAgain({
            message:
              "This address was already invited a moment ago. Try again in an hour.",
          }),
        );
        expect(story.model.notice).toEqual({
          tone: "warning",
          text: "This address was already invited a moment ago. Try again in an hour.",
        });
      }),
  );

  it.effect("says why an invitation was refused, under the form", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("pending", []);
      s.fire(Locator.attr("data-slot", "invite-form"), "submit", {
        entries: [
          ["email", person.email],
          ["role", "member"],
        ],
      }).expectExact(InviteMember);
      s.resolve(
        InviteMember,
        InvitationsSectionMessage.FailedInvite({
          message:
            "Someone with this address is already a member of the workspace.",
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "Someone with this address is already a member of the workspace.",
      );
    }),
  );

  it.effect(
    "says under the form when the address is not one an invitation can go to",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("pending", []);
        s.fire(Locator.attr("data-slot", "invite-form"), "submit", {
          entries: [
            ["email", "nia@example..com"],
            ["role", "member"],
          ],
        }).expectExact(InviteMember);
        const message = refusal({
          _tag: "AddressNotInvitable",
          field: "email",
          message:
            "This is not an address an invitation can be sent to. Check it for a typo.",
        });
        s.resolve(
          InviteMember,
          InvitationsSectionMessage.FailedInvite({ message }),
        );
        s.expect(HtmlLocator.role("alert")).toHaveText(message);
      }),
  );

  it.effect(
    "refuses an address that is not one, or a role above the viewer's, without asking",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(InvitationsSectionNoDeps, props);
        story.loaded("pending", []);
        story.send(
          InvitationsSectionMessage.SubmittedInviteForm({
            email: "not an address",
            role: "member",
          }),
        );
        expect(story.model.inviteError).toMatch(/one email address/);
        story.send(
          InvitationsSectionMessage.SubmittedInviteForm({
            email: invited,
            role: "owner",
          }),
        );
        expect(story.model.inviteError).toBe(
          "Choose a role no higher than your own.",
        );
        story.expectNone();
      }),
  );

  it.effect("revokes an invitation only once the person has confirmed", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("pending", [pending("inv_1", invited, "admin")]);
      s.click(
        HtmlLocator.role("button", {
          name: `Revoke the invitation to ${invited}`,
        }),
      ).expectNone();
      s.expect(Locator.text(`Revoke the invitation to ${invited}?`)).toExist();
      s.expect(Locator.text("they will not join as an admin")).toExist();

      s.click(
        HtmlLocator.role("button", { name: "Revoke invitation" }),
      ).expectExact(RevokeInvitation);
      expect(s.pending[0]?.command.args).toEqual({
        workspaceId,
        invitationId: "inv_1",
        email: invited,
      });
      s.resolve(
        RevokeInvitation,
        InvitationsSectionMessage.SucceededRevoke({ email: invited }),
      );
      s.expect(Locator.attr("data-slot", "invitation-notice")).toHaveText(
        /The invitation to nia@acme\.test was revoked/,
      );

      const story = yield* Story.make(InvitationsSectionNoDeps, props);
      story.loaded("pending", [pending("inv_1", invited)]);
      story.send(
        InvitationsSectionMessage.ClickedRevoke({
          invitationId: InvitationId.make("inv_1"),
        }),
      );
      story.send(InvitationsSectionMessage.CancelledRevoke());
      expect(story.model.revoking).toBeNull();
      story.expectNone();
    }),
  );

  it.effect("says when what is pending could not be read", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loadFailed(
        "pending",
        new Failure({
          reason: "unreachable",
          message: "Durablehooks could not be reached. Try again.",
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(/could not be/);
      s.expect(Locator.attr("data-slot", "invite-form")).toExist();
    }),
  );
});

describe("InvitationPage", () => {
  const route = AppRoute.Invitation({
    params: { invitationId },
    search: { email: invited },
  });
  const open = () =>
    HtmlScene.make(InvitationPageNoDeps, { route, email: invited });

  it.effect(
    "says who invited them, to what, as what, and accepting goes to the workspace",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("methods", mailOn);
        s.loaded("invitation", received());

        s.expect(HtmlLocator.role("heading", { name: "Join Acme?" })).toExist();
        s.expect(
          Locator.text(
            "invited you to join the workspace Acme on Durablehooks, as an admin.",
          ),
        ).toExist();
        s.expect(Locator.text("Mara Lind (mara@acme.test)")).toExist();
        s.expect(Locator.text("It works until 4 Dec 2026")).toExist();

        s.click(HtmlLocator.role("button", { name: "Accept" })).expectExact(
          AcceptInvitation,
        );
        expect(s.pending[0]?.command.args).toEqual({ invitationId });
        s.resolve(
          AcceptInvitation,
          InvitationPageMessage.SucceededAcceptInvitation({
            workspace: "Acme",
            environmentId,
          }),
        ).expectExact(Router.Replace);
        expect(s.pending[0]?.command.args).toEqual({
          route: AppRoute.Overview({ params: { environmentId } }),
        });
        s.resolve(Router.Replace, "navigated");
        s.expect(Locator.text("You have joined Acme")).toExist();
      }),
  );

  it.effect(
    "a workspace with no environment opens where the dashboard would",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(InvitationPageNoDeps, {
          route,
          email: invited,
        });
        story.loaded("methods", mailOn);
        story.loaded("invitation", received());
        story
          .send(
            InvitationPageMessage.SucceededAcceptInvitation({
              workspace: "Acme",
              environmentId: null,
            }),
          )
          .expectExact(Router.Replace);
        expect(story.pending[0]?.command.args).toEqual({
          route: AppRoute.Home(),
        });
        story.resolve(Router.Replace, "navigated");
      }),
  );

  it.effect("declines, and says why an answer was not taken", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("methods", mailOn);
      s.loaded("invitation", received());
      s.click(HtmlLocator.role("button", { name: "Decline" })).expectExact(
        DeclineInvitation,
      );
      s.resolve(
        DeclineInvitation,
        InvitationPageMessage.FailedDeclineInvitation({
          message: "This invitation has expired. Ask for another.",
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "This invitation has expired. Ask for another.",
      );
    }),
  );

  it.effect("says plainly what became of one that cannot be answered", () =>
    Effect.gen(function* () {
      for (const [state, title] of [
        ["expired", "This invitation has expired"],
        ["canceled", "This invitation was revoked"],
        ["accepted", "You have joined Acme"],
        ["rejected", "You declined this invitation"],
      ] as const) {
        const s = yield* open();
        s.loaded("methods", mailOn);
        s.loaded("invitation", received(state));
        s.expect(HtmlLocator.role("heading", { name: title })).toExist();
        s.expect(HtmlLocator.role("button", { name: "Accept" })).toBeAbsent();
        s.expect(
          HtmlLocator.role("link", { name: "Open the dashboard" }),
        ).toExist();
      }
    }),
  );

  it.effect(
    "for another account, or an identifier that is not one, says there is none, as whom, and signs out",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("methods", mailOn);
        s.loadFailed(
          "invitation",
          new Failure({
            reason: "not-found",
            message: "There is no invitation here for this account.",
          }),
        );
        s.expect(
          HtmlLocator.role("heading", {
            name: "There is no invitation here for this account",
          }),
        ).toExist();
        s.expect(Locator.text(invited)).toExist();
        s.click(HtmlLocator.role("button", { name: "Sign out" })).expectExact(
          SignOutOfInvitation,
        );
        s.resolve(SignOutOfInvitation, InvitationPageMessage.FailedSignOut());
        s.expect(HtmlLocator.role("alert")).toHaveText(
          /could not be signed out/,
        );
      }),
  );

  it.effect("with mail off, is the page that is not there", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("methods", mailOff);
      s.expect(
        HtmlLocator.role("heading", { name: "Page not found" }),
      ).toExist();
    }),
  );
});

describe("the way in, from a link that names an address", () => {
  const invitation = AppRoute.Invitation({
    params: { invitationId },
    search: { email: invited },
  });

  it.effect(
    "for an invitation, fixes the address, starts on making an account, and says only that they were invited",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignInPageNoDeps, {
          route: invitation,
        });
        s.loaded("methods", mailOn);
        expect(Scene.children(s.view, SignInForm)[0]?.props).toEqual({
          mode: "sign-up",
          reason: invitedReason,
          mail: true,
          passwordChanged: false,
          fixedEmail: invited,
          passkeys: false,
        });
        expect(invitedReason).not.toMatch(/Acme/);
      }),
  );

  it.effect("for the sign-up an operator mailed, fixes the address", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignInPageNoDeps, {
        route: AppRoute.SignUp({ search: { email: invited } }),
      });
      s.loaded("methods", mailOn);
      expect(Scene.children(s.view, SignInForm)[0]?.props).toEqual({
        mode: "sign-up",
        mail: true,
        passwordChanged: false,
        fixedEmail: invited,
        passkeys: false,
      });
    }),
  );

  it.effect(
    "on a link that names an address, draws no form until it knows whether the address is fixed",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignInPageNoDeps, {
          route: AppRoute.SignUp({ search: { email: invited } }),
        });
        // Drawn now, the form would be replaced under the person's hands.
        expect(Scene.children(s.view, SignInForm)).toEqual([]);
        s.expect(Locator.text("Loading…")).toExist();
        s.loaded("methods", mailOn);
        expect(Scene.children(s.view, SignInForm)[0]?.props).toMatchObject({
          fixedEmail: invited,
        });

        // A link that names nobody waits for nothing.
        const plain = yield* HtmlScene.make(SignInPageNoDeps, {
          route: AppRoute.SignUp({ search: {} }),
        });
        expect(Scene.children(plain.view, SignInForm)).toHaveLength(1);
        plain.keepPending("methods");
      }),
  );

  it.effect(
    "with mail off, fixes nothing and says nothing of invitations",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignInPageNoDeps, {
          route: AppRoute.SignUp({ search: { email: invited } }),
        });
        s.loaded("methods", mailOff);
        expect(Scene.children(s.view, SignInForm)[0]?.props).toEqual({
          mode: "sign-up",
          mail: false,
          passwordChanged: false,
          passkeys: false,
        });
      }),
  );

  it.effect("using a different address leaves the link behind", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignInPageNoDeps, { route: invitation });
      s.loaded("methods", mailOn);
      s.childEmit(
        SignInForm,
        SignInFormEvents.RequestedOtherAddress(),
      ).expectExact(Router.Push);
      expect(s.pending[0]?.command.args).toEqual({
        route: AppRoute.SignUp({ search: {} }),
      });
      s.resolve(Router.Push, "navigated");

      const story = yield* Story.make(SignInPageNoDeps, { route: invitation });
      story.loaded("methods", mailOn);
      story.send(SignInPageMessage.RequestedMode({ mode: "sign-in" }));
      story
        .send(SignInPageMessage.RequestedOtherAddress())
        .expectExact(Router.Push);
      expect(story.pending[0]?.command.args).toEqual({
        route: AppRoute.SignIn({ search: {} }),
      });
      story.resolve(Router.Push, "navigated");
    }),
  );

  it.effect(
    "the form shows the fixed address read-only, and offers another",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignInFormNoDeps, {
          mode: "sign-up",
          mail: true,
          passwordChanged: false,
          fixedEmail: invited,
          passkeys: false,
        });
        s.expect(HtmlLocator.label("Email")).toHaveAttributes({
          readonly: "",
          value: invited,
        });
        s.click(
          HtmlLocator.role("button", { name: "Use a different address" }),
        );
        s.emitted(SignInFormEvents.RequestedOtherAddress());

        const typed = yield* HtmlScene.make(SignInFormNoDeps, {
          mode: "sign-up",
          mail: true,
          passwordChanged: false,
          passkeys: false,
        });
        typed.expect(HtmlLocator.label("Email")).toHaveAttributes({
          readonly: false,
        });
        typed
          .expect(
            HtmlLocator.role("button", { name: "Use a different address" }),
          )
          .toBeAbsent();
      }),
  );
});

describe("App, at an invitation's address", () => {
  const route = AppRoute.Invitation({
    params: { invitationId },
    search: { email: invited },
  });
  /** The root at the address, its page told to analytics. */
  const open = () =>
    HtmlScene.make(AppNoDeps, { route, startedAt: now }).pipe(
      Effect.map((s) =>
        s.resolve(RecordPage.make({ page: pageOf(route) }), Component.noop),
      ),
    );

  it.effect("shows the invitation to someone signed in, as whom they are", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("viewer", signedIn);
      s.resolve(Identify.make({ personId: person.id }), Component.noop);
      expect(Scene.children(s.view, InvitationPage)[0]?.props).toEqual({
        route,
        email: person.email,
      });
    }),
  );

  it.effect("with sign-in off, there are no invitations", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("viewer", Viewer.Local());
      s.expect(Locator.text("Page not found")).toExist();
      expect(Scene.children(s.view, InvitationPage)).toEqual([]);
    }),
  );
});
