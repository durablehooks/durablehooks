// Partition the integration lanes across two CI runners. Hosted and billing
// hash passwords for several accounts in a single test. Sharing CPU with
// another stack can push those tests past their three-second budget.
import { names, type LaneName } from "../test/integration/Lanes.ts";

const serial: ReadonlyArray<LaneName> = ["hosted", "billing", "usage-object"];

export const shard = (name: string) => {
  if (name !== "serial" && name !== "parallel") {
    throw new Error("Expected serial or parallel");
  }
  return {
    concurrency: name === "serial" ? 1 : 2,
    lanes: names.filter(
      (lane) => serial.includes(lane) === (name === "serial"),
    ),
  };
};

if (import.meta.main) {
  const { concurrency, lanes } = shard(process.argv[2] ?? "");
  if (!lanes.length) throw new Error("Empty CI partition");
  const child = Bun.spawn(
    [
      process.execPath,
      "run",
      "test:integration",
      ...lanes.map((lane) => `--lane=${lane}`),
      `--concurrency=${concurrency}`,
      ...process.argv.slice(3),
    ],
    { stdout: "inherit", stderr: "inherit" },
  );
  process.exitCode = await child.exited;
}
