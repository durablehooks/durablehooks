/**
 * Alerts in words, as Settings' Alerts section, the Issues screen and the
 * Overview say them: who is told, in one line (`summaryOf`), why mail is
 * not offered, how a test left, and what an alert is. Pure, so each is a
 * row in a table.
 *
 * Mail counts as telling someone only where it is offered: a choice kept
 * from before a deployment stopped sending mail tells nobody.
 */
import type { AlertsView, MailOffered } from "@durablehooks/api/Alerts";
import type { Channel } from "@durablehooks/alerts/domain/AlertSettings";

/** What is sent, and when, in one line. */
export const whatIsSent =
  "Sent when a destination starts failing and when it is resolved: at most one opening alert per destination every 15 minutes.";

/** Whether the members are mailed now: chosen, and offered here. */
export const mailsMembers = (view: AlertsView): boolean =>
  view.mail && view.mailOffered === "yes";

/** Who is told, in a line, and whether anyone is. */
export const summaryOf = (
  view: AlertsView,
): { readonly on: boolean; readonly text: string } => {
  const to = [
    ...(mailsMembers(view) ? ["the members by mail"] : []),
    ...(view.webhook === null ? [] : [view.webhook.host]),
  ];
  return to.length === 0
    ? { on: false, text: "No one is alerted when a destination fails." }
    : { on: true, text: `Alerts go to ${to.join(" and to ")}.` };
};

/** Why mail is not offered here, or `null` where it is. */
export const mailNotOffered = (offered: MailOffered): string | null => {
  switch (offered) {
    case "yes":
      return null;
    case "mail-off":
      return "This deployment sends no mail, so alerts cannot be mailed.";
    case "sign-in-off":
      return "With sign-in off there are no members to mail.";
  }
};

/** How a test alert left, in a sentence. */
export const testedText = (
  channels: ReadonlyArray<Channel>,
  host: string | null,
): string => {
  const ways = channels.map((channel) =>
    channel === "mail"
      ? "by mail to the members"
      : host === null
        ? "to the webhook"
        : `to ${host}`,
  );
  return `A test alert is on its way ${ways.join(" and ")}.`;
};
