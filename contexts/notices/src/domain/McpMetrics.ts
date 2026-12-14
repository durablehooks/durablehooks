/** Only fixed counters can leave an enrolled hosted environment. Keep
 * synthetic probes separate from observations by internal operators. */
export const groups = ["dogfood", "probe"] as const;
export type Group = (typeof groups)[number];
export const signals = [
  "successful reads",
  "investigation reads",
  "failed calls",
  "missing tools",
  "diagnosed",
  "unresolved",
  "dashboard fallbacks",
  "api fallbacks",
  "missing capabilities",
  "diagnosed under 1m",
  "diagnosed 1 to 5m",
  "diagnosed 5 to 15m",
  "diagnosed over 15m",
] as const;
export type Signal = (typeof signals)[number];
export const labels = groups.flatMap((group) =>
  signals.map((signal) => `mcp ${group} ${signal}` as const),
);
export type Label = (typeof labels)[number];
