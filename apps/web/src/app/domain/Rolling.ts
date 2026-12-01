/**
 * How long a rolled secret stays accepted beside the new one, as the
 * dashboard offers it when a source's secret or a destination's signing
 * secret is rolled: none, an hour, a day (the choice it starts on, as
 * `dh` suggests with `--keep 24h`), or seven days, the most the API keeps
 * one (`Rolling.maxKeepSeconds` in the signatures context). The field
 * that offers them is called "Keep old secret", so each choice is a span
 * of time and no more.
 */
import { maxKeepSeconds } from "@durablehooks/signatures/domain/Rolling";

export const keepChoices = [
  { seconds: 0, label: "Don't keep" },
  { seconds: 3_600, label: "1 hour" },
  { seconds: 86_400, label: "1 day" },
  { seconds: maxKeepSeconds, label: "7 days" },
] as const;

/** What the field that offers `keepChoices` is called. */
export const keepLabel = "Keep old secret";

/** Why keeping the old one is worth it, beside that field. */
export const keepTip = "Either secret passes until then";

/** The choice a roll starts on: a day. */
export const defaultKeep = 86_400;

/** What the form sent, as seconds the API takes: anything else is none. */
export const keepOf = (text: string): number =>
  keepChoices.find((choice) => String(choice.seconds) === text)?.seconds ?? 0;
