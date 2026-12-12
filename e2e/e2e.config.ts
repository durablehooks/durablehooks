/** The outer harness starts the stacks and passes their local site to e2e. All checks are deterministic. */
import type { E2EConfig } from "e2e";
import { availableParallelism } from "node:os";
import { ciReporter } from "./support/CiReporter.ts";
import { chromium } from "./support/Chromium.ts";

const url = process.env["DURABLEHOOKS_E2E_WEB_URL"];
if (!url) throw new Error("Run browser journeys through bun run test:e2e");

export default {
  projectId: "durablehooks",
  tests: ["journeys/**/*.e2e.ts"],
  targets: [
    {
      name: "chromium",
      engine: chromium,
      app: { url },
    },
  ],
  workers: Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))),
  retries: 0,
  reporters: process.env["CI"] ? [ciReporter] : ["list", "junit"],
} satisfies E2EConfig;
