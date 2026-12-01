/**
 * The port an alert is mailed to one member through, worded already
 * (`Wording.mail`). A deployment that sends no mail has none: the alerter
 * is then given `None`, and mail alerts are dropped.
 */
import { Context, type Effect } from "effect";
import type { NotSentNow } from "./SendFailures.ts";

export interface AlertMail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export class AlertMailer extends Context.Service<
  AlertMailer,
  { readonly send: (mail: AlertMail) => Effect.Effect<void, NotSentNow> }
>()("@durablehooks/alerts/application/AlertMailer") {}
