/**
 * How long a rolled secret stays accepted beside the new one, as the
 * dashboard offers it when a source's secret or a destination's signing
 * secret is rolled: none, an hour, a day (the choice it starts on, as
 * `dh` suggests with `--keep 24h`), or seven days, the most the API keeps
 * one (`Rolling.maxKeepSeconds` in the signatures context).
 */
import { maxKeepSeconds } from "@durablehooks/signatures/domain/Rolling";

export const keepChoices = [
  { seconds: 0, label: "No: accept only the new one" },
  { seconds: 3_600, label: "For an hour" },
  { seconds: 86_400, label: "For a day" },
  { seconds: maxKeepSeconds, label: "For 7 days, the most" },
] as const;

/** The choice a roll starts on: a day. */
export const defaultKeep = 86_400;

/** What the form sent, as seconds the API takes: anything else is none. */
export const keepOf = (text: string): number =>
  keepChoices.find((choice) => String(choice.seconds) === text)?.seconds ?? 0;
