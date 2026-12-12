/** Workspace actions available from the dashboard. Authentication and the
 * provider's checkout remain browser handoffs. Print no link until requested. */
import { InvitationsGroup, UsageGroup } from "@durablehooks/api/Api";
import { InvitationId } from "@durablehooks/tenancy/domain/Invitation";
import { EmailAddress } from "@durablehooks/tenancy/domain/AllowedAddress";
import { WorkspaceRole } from "@durablehooks/tenancy/domain/WorkspaceRole";
import { Effect, Option, Schema } from "effect";
import { Argument, Command, Flag, Prompt } from "effect/cli";
import {
  actedOn,
  sessionEnded,
  answerOf,
  client,
  show,
  workspaceFlag,
} from "../Dh.ts";

import { workspaceOf } from "./Workspaces.ts";
import { problem, pretty } from "../CommandResult.ts";

const { endpoints } = InvitationsGroup;
const workspace = { workspace: workspaceFlag };
const invitationId = Argument.String("invitation").pipe(
  Argument.withSchema(InvitationId),
);
const list = Command.make(
  "list",
  workspace,
  Effect.fn(function* ({ workspace }) {
    const api = yield* client;
    const value = yield* api.invitations
      .pending({ params: { workspaceId: yield* workspaceOf(workspace) } })
      .pipe(sessionEnded);
    yield* show(
      answerOf(endpoints.pending),
      value,
      (rows) =>
        rows.map((row) => pretty(row)).join("\n") || "No pending invitations.",
    );
  }),
).pipe(Command.withDescription("List pending workspace invitations"));
const invite = Command.make(
  "invite",
  {
    ...workspace,
    email: Argument.String("email").pipe(Argument.withSchema(EmailAddress)),
    role: Flag.Literals("role", WorkspaceRole.literals).pipe(
      Flag.withDefault("member" as const),
    ),
  },
  Effect.fn(function* ({ workspace, email, role }) {
    const api = yield* client;
    const workspaceId = yield* workspaceOf(workspace);
    const result = yield* api.invitations
      .invite({ params: { workspaceId }, payload: { email, role } })
      .pipe(sessionEnded);
    yield* actedOn("workspace " + workspaceId);
    yield* show(answerOf(endpoints.invite), result, pretty);
  }),
).pipe(Command.withDescription("Send an invitation to a workspace"));
const resend = Command.make(
  "resend",
  { ...workspace, invitationId },
  Effect.fn(function* ({ workspace, invitationId }) {
    const api = yield* client;
    const workspaceId = yield* workspaceOf(workspace);
    const result = yield* api.invitations
      .sendAgain({ params: { workspaceId, invitationId } })
      .pipe(sessionEnded);
    yield* actedOn("workspace " + workspaceId);
    yield* show(answerOf(endpoints.sendAgain), result, pretty);
  }),
).pipe(Command.withDescription("Resend a pending invitation"));
const revoke = Command.make(
  "revoke",
  { ...workspace, invitationId },
  Effect.fn(function* ({ workspace, invitationId }) {
    const api = yield* client;
    const workspaceId = yield* workspaceOf(workspace);
    yield* api.invitations
      .revoke({ params: { workspaceId, invitationId } })
      .pipe(sessionEnded);
    yield* actedOn("workspace " + workspaceId);
    yield* show(
      Schema.Struct({ revoked: InvitationId }),
      { revoked: invitationId },
      () => "Invitation revoked.",
    );
  }),
).pipe(Command.withDescription("Revoke a pending invitation"));
const read = Command.make(
  "get",
  { invitationId },
  Effect.fn(function* ({ invitationId }) {
    const api = yield* client;
    yield* show(
      answerOf(endpoints.read),
      yield* api.invitations
        .read({ params: { invitationId } })
        .pipe(sessionEnded),
      pretty,
    );
  }),
).pipe(Command.withDescription("Read an invitation addressed to you"));
const accept = Command.make(
  "accept",
  { invitationId },
  Effect.fn(function* ({ invitationId }) {
    const api = yield* client;
    const value = yield* api.invitations
      .accept({ params: { invitationId } })
      .pipe(sessionEnded);
    yield* actedOn();
    yield* show(answerOf(endpoints.accept), value, pretty);
  }),
).pipe(Command.withDescription("Accept an invitation addressed to you"));
const decline = Command.make(
  "decline",
  { invitationId },
  Effect.fn(function* ({ invitationId }) {
    const api = yield* client;
    yield* api.invitations
      .decline({ params: { invitationId } })
      .pipe(sessionEnded);
    yield* actedOn();
    yield* show(
      Schema.Struct({ declined: InvitationId }),
      { declined: invitationId },
      () => "Invitation declined.",
    );
  }),
).pipe(Command.withDescription("Decline an invitation addressed to you"));
export const invitations = Command.make("invitations").pipe(
  Command.withDescription("Manage workspace invitations"),
  Command.withSubcommands([
    list,
    invite,
    resend,
    revoke,
    read,
    accept,
    decline,
  ]),
);

export const usage = Command.make(
  "usage",
  workspace,
  Effect.fn(function* ({ workspace }) {
    const api = yield* client;
    const value = yield* api.usage
      .workspace({ params: { workspaceId: yield* workspaceOf(workspace) } })
      .pipe(sessionEnded);
    yield* show(answerOf(UsageGroup.endpoints.workspace), value, pretty);
  }),
).pipe(Command.withDescription("Show plan, current usage and allowance"));
const plan = Argument.Literals("plan", ["pro", "scale"]);
const portal = Command.make(
  "portal",
  workspace,
  Effect.fn(function* ({ workspace }) {
    const api = yield* client;
    const workspaceId = yield* workspaceOf(workspace);
    const link = yield* api.usage
      .portal({ params: { workspaceId } })
      .pipe(sessionEnded);
    yield* actedOn("workspace " + workspaceId);
    yield* show(answerOf(UsageGroup.endpoints.portal), link, (r) => r.url);
  }),
).pipe(
  Command.withDescription(
    "Get a private billing portal link. Open it yourself.",
  ),
);
const checkout = Command.make(
  "checkout",
  { ...workspace, plan },
  Effect.fn(function* ({ workspace, plan }) {
    const api = yield* client;
    const workspaceId = yield* workspaceOf(workspace);
    const link = yield* api.usage
      .checkout({ params: { workspaceId }, payload: { plan } })
      .pipe(sessionEnded);
    yield* actedOn("workspace " + workspaceId);
    yield* show(answerOf(UsageGroup.endpoints.checkout), link, (r) => r.url);
  }),
).pipe(
  Command.withDescription(
    "Start hosted checkout and print the private checkout link",
  ),
);
const change = Command.make(
  "change",
  {
    ...workspace,
    plan,
  },
  Effect.fn(function* ({ workspace, plan }) {
    // Only the billing owner should confirm an immediate charge. An unattended
    // client can request a checkout or portal link for a person to review.
    if (
      Option.isNone(workspace) ||
      !process.stdin.isTTY ||
      !process.stdout.isTTY
    )
      return yield* problem(
        "Plan changes can charge immediately. Specify --workspace in an interactive terminal to confirm.",
      );
    const workspaceId = workspace.value;
    const api = yield* client;
    const confirmed = yield* Prompt.Confirm({
      message:
        "Change " +
        workspaceId +
        " to " +
        plan +
        "? Upgrades may charge immediately.",
      initial: false,
    }).pipe(Effect.orElseSucceed(() => false));
    if (!confirmed) return yield* problem("Plan change cancelled.");
    const result = yield* api.usage
      .change({ params: { workspaceId }, payload: { plan } })
      .pipe(sessionEnded);
    yield* actedOn("workspace " + workspaceId);
    yield* show(answerOf(UsageGroup.endpoints.change), result, pretty);
  }),
).pipe(
  Command.withDescription(
    "Change a paid plan. Upgrades can cause immediate charges.",
  ),
);
export const billing = Command.make("billing").pipe(
  Command.withDescription("Manage workspace billing"),
  Command.withSubcommands([portal, checkout, change]),
);
