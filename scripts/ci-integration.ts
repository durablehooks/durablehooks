import { names, type LaneName } from "../test/integration/Lanes.ts";

// In Actions, hosted (~61s) needs the CPU during its three-second test
// budgets. Two smaller lanes (~21s) follow it. The rest take ~160s in
// aggregate, shared by two workers. New lanes land in the parallel set.
const serial: ReadonlyArray<LaneName> = [
  "hosted",
  "destinations",
  "usage-object",
];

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
