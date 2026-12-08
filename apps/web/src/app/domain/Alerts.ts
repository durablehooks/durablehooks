/**
 * Alerts in words, as Settings' Alerts section, the Issues screen and the
 * Overview say them: who is told, in one line (`summaryOf`), why mail is
 * not offered, how a test left, and when an alert is sent. Pure, so each is a
 * row in a table.
 *
 * Mail counts as telling someone only where it is offered: a choice kept
 * from before a deployment stopped sending mail tells nobody.
 */
import type { AlertsView, MailOffered } from "@durablehooks/api/Alerts";
import type { Channel } from "@durablehooks/alerts/domain/AlertSettings";

/** When an alert is sent, and the rate rule, for a tooltip. */
export const whenSent =
  "Sent when a destination starts failing and when it recovers, at most one opening alert per destination every 15 minutes";

/** Whether the members are mailed now: chosen, and offered here. */
export const mailsMembers = (view: AlertsView): boolean =>
  view.mail && view.mailOffered === "yes";

/**
 * Whether anyone is told, and who, as a fragment: what the link to the
 * alert settings says on hover, beside "Set up alerts" or "Alerts on".
 */
export const summaryOf = (
  view: AlertsView,
): { readonly on: boolean; readonly text: string } => {
  const to = [
    ...(mailsMembers(view) ? ["the members by mail"] : []),
    ...(view.webhook === null ? [] : [view.webhook.host]),
  ];
  return to.length === 0
    ? { on: false, text: "No one is alerted when a destination fails" }
    : { on: true, text: `Alerts go to ${to.join(" and to ")}` };
};

/** Why mail is not offered here, or `null` where it is. */
export const mailNotOffered = (offered: MailOffered): string | null => {
  switch (offered) {
    case "yes":
      return null;
    case "mail-off":
      return "Not available: this deployment sends no mail";
    case "sign-in-off":
      return "Not available with sign-in off";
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
