/**
 * Inviting a teammate, in real browsers. An owner invites, from Settings'
 * Members, an address nothing else lets sign up; the person invited
 * follows the link in the mail, makes an account with the address the link
 * fixed, enters the code mailed to it, accepts, and is in the workspace;
 * the owner sees them among the members, and the invitation gone from
 * what is pending.
 *
 * The documented promises (docs/definition.md, "Invitations"): an owner or
 * an admin invites by address and role, on a deployment that sends mail;
 * the invited address may sign up whatever the allowlist says; the link
 * leads to the dashboard's screen for the invitation, which shows it only
 * to the account with the invited address and answers anyone else as it
 * answers an identifier that never existed; a signed-out person is told
 * only that they were invited to a workspace.
 *
 * Proven a layer down: an invitation revoked, read as cancelled by its
 * person, who cannot accept it, and gone from what is pending; anyone
 * else answered as for one that never was
 * (`test/integration/invitations.test.ts`); the screen's words for each,
 * Revoke asked first, and Sign out leaving the address as it is
 * (`apps/web/test/app/Invitations.test.ts`).
 *
 * Every address here carries the stage's name (`LocalStack.addressFor`),
 * so the mail to it is the stage's, and is removed with it.
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import * as Browser from "../../support/Browser.ts";
import * as Chrome from "../../support/Chrome.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import {
  confirmOnPage,
  inChrome,
  press,
  submit,
} from "../../support/InChrome.ts";
import { addressFor, HostedStack } from "../../support/LocalStack.ts";
import * as Mailbox from "../../support/Mailbox.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

/** What the way in says at an invitation's link, and nothing more. */
const invitedLine = "You were invited to join a workspace.";

/** The owner, signed in to the dashboard on a page of their own, at Members. */
const ownersMembers = (chromePath: string) =>
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { email, production } = yield* owner;
    const page = yield* Chrome.launch(chromePath);
    yield* page.navigate(`${hosted.webUrl}/app/sign-in`);
    yield* page.says("Sign in to Durablehooks");
    yield* submit(page, { email, password: Owner.password });
    yield* page.says("production", "30 seconds");
    const members = `${hosted.webUrl}/app/env/${production.id}/settings?section=members`;
    yield* page.navigate(members);
    yield* page.says("Pending invitations", "30 seconds");
    return { page, members };
  });

/** Invites an address from Members, with a role, as a person does. */
const invite = (
  page: Chrome.Page,
  email: string,
  role: "member" | "admin" | "owner",
) =>
  Effect.gen(function* () {
    yield* page.evaluate(
      `document.querySelector("[data-slot=invite-form] select[name=role]").value = ${JSON.stringify(role)}`,
    );
    yield* submit(page, { email }, "[data-slot=invite-form]");
    yield* page.says(`Invited ${email}`);
  });

/** The text of the list of pending invitations, under its heading. */
const pendingList = (page: Chrome.Page) =>
  page
    .evaluate(
      `(() => { const heading = [...document.querySelectorAll("h2")].find((each) => each.textContent.trim() === "Pending invitations"); return heading ? heading.closest("section").textContent : ""; })()`,
    )
    .pipe(Effect.map(String));

/**
 * Waits for an invitation's row in the pending list. The list is read
 * again once an invitation is made: until it has been, the row and its
 * buttons are not there to read or press.
 */
const listed = (page: Chrome.Page, email: string) =>
  eventually(
    Effect.flatMap(pendingList(page), (text) =>
      holds("the list of pending invitations", text, (list) =>
        list.includes(email),
      ),
    ),
    { what: "the invitation to be listed as pending", within: "30 seconds" },
  );

/** The fixed address on the form the way in shows: its value, and whether it can be typed over. */
const fixedAddress = (page: Chrome.Page) =>
  page
    .evaluate(
      `(() => { const input = document.querySelector("form input[name=email]"); return JSON.stringify({ value: input.value, readOnly: input.readOnly }); })()`,
    )
    .pipe(
      Effect.map(
        (json) =>
          JSON.parse(String(json)) as {
            readonly value: string;
            readonly readOnly: boolean;
          },
      ),
    );

inChrome(
  "an owner invites an address, whose person signs up from the mail with the address fixed, confirms it, accepts, and is a member",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const { workspace } = yield* owner;
      const invited = addressFor(
        hosted.name,
        `teammate-${yield* Names.word(8)}`,
        "example.test",
      );

      // Nothing else lets the address make an account.
      const site = yield* Browser.make(hosted.webUrl);
      expect(
        (yield* site.signUp({
          name: "Nobody yet",
          email: addressFor(
            hosted.name,
            `uninvited-${yield* Names.word(8)}`,
            "example.test",
          ),
          password: Owner.password,
        })).status,
      ).toBe(403);

      // The owner invites it, as an admin, from Members.
      const { page: owners, members } = yield* ownersMembers(chromePath);
      yield* invite(owners, invited, "admin");
      yield* listed(owners, invited);

      // The mail's link is the dashboard's screen for the invitation.
      const link = yield* Mailbox.link(invited, "invitation");
      expect(link).toStartWith(`${hosted.webUrl}/app/invitations/`);

      // Signed out, the link says only that they were invited, with the
      // address fixed, on the form that makes an account.
      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(link);
      yield* page.says(invitedLine);
      yield* page.says("Create your account");
      expect(yield* fixedAddress(page)).toEqual({
        value: invited,
        readOnly: true,
      });
      expect(yield* page.text("main")).not.toContain(workspace.name);
      yield* submit(page, { name: "Teammate", password: Owner.password });

      // The code mailed to the address, and then the invitation itself, at
      // the same link.
      yield* confirmOnPage(page, invited);
      yield* page.says(`Join ${workspace.name}?`, "30 seconds");
      yield* page.says("as an admin");
      expect(yield* page.address).toStartWith("/app/invitations/");
      yield* press(page, "Accept");

      // Accepting goes to the workspace.
      yield* eventually(
        Effect.flatMap(page.address, (address) =>
          holds(`the workspace's environment`, address, (path) =>
            path.startsWith("/app/env/"),
          ),
        ),
        { what: "the workspace to open", within: "30 seconds" },
      );
      yield* page.says(workspace.name);

      // The owner sees them among the members, and nothing pending for them.
      yield* owners.navigate(members);
      yield* owners.says(invited, "30 seconds");
      yield* owners.says("Pending invitations");
      // Read once the list has loaded: while it loads it names nobody.
      yield* eventually(
        Effect.flatMap(pendingList(owners), (text) =>
          holds(
            "the list of pending invitations, loaded and without them",
            text,
            (list) => !list.includes("Loading") && !list.includes(invited),
          ),
        ),
        { what: "the invitation gone from pending", within: "30 seconds" },
      );
    }),
  { timeout: 120_000 },
);
