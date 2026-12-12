/**
 * Keep only fixed categories and counts from the stacks, plus failed HTTP
 * operations seen by this attempt. The raw logs contain mail, signed URLs
 * and credentials. They must never enter the CI artifact directory.
 */
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Option } from "effect";
import * as Instances from "./Instances.ts";

/** Shared stacks can serve other journeys during the same interval. */
export const watchStack = (path: string) => {
  let start: number;
  try {
    start = statSync(path).size;
  } catch {
    return () => null;
  }
  return () => {
    let lines: string[];
    try {
      lines = readFileSync(path).subarray(start).toString().split("\n");
    } catch {
      // A lost stack should not cost the failed request's status.
      return null;
    }
    const count = (pattern: RegExp) =>
      lines.filter((line) => pattern.test(line)).length;
    return {
      workerErrors: count(/ERROR:|Failed to spawn the Workers runtime/),
      authWarnings: count(/(?:WARN|ERROR) \[Better Auth\]/),
      sessionErrors: count(
        /the session could not be read|reading the session failed/,
      ),
      storeErrors: count(/a store was unavailable|a store failed/),
      mailAttempts: count(/send_email binding called/),
    };
  };
};

export const watchStacks = () => {
  const current = Effect.runSync(Instances.read);
  if (Option.isNone(current) || !Instances.isUp(current.value)) return;
  const { open, hosted } = current.value;
  const local = watchStack(open.logFile);
  const signedIn = hosted && watchStack(hosted.logFile);
  return () => ({ open: local(), hosted: signedIn?.() ?? null });
};

/** Only emit known route families. Even the status text can be user input. */
const networkFailure = (text: string) => {
  const match =
    /^(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD) (?:https?:\/\/[^/\s]+)?(\/\S*) (\d{3})\b/.exec(
      text,
    );
  if (!match) return { operation: "unclassified" };
  const path = match[2] ?? "";
  const operation =
    [
      "/api/auth/sign-in",
      "/api/auth/sign-up",
      "/api/auth",
      "/v1/whoami",
      "/v1/environments",
      "/v1/workspaces",
      "/v1",
      "/app",
    ].find(
      (prefix) =>
        path === prefix ||
        path.startsWith(prefix + "/") ||
        path.startsWith(prefix + "?"),
    ) ?? "other";
  return { method: match[1], operation, status: Number(match[3]) };
};

export const saveFailure = (
  file: string,
  line: number | undefined,
  log: readonly { source: string; step?: number; text: string }[],
  stacks: ReturnType<typeof watchStacks>,
) => {
  const network = log
    .filter((entry) => entry.source === "network")
    .slice(-30)
    .map((entry) => ({
      step: entry.step === undefined ? undefined : entry.step + 1,
      ...networkFailure(entry.text),
    }));
  const report = { file, line, network, stacksDuringTest: stacks?.() ?? null };
  const directory = mkdtempSync(join(tmpdir(), "durablehooks-e2e-browser-"));
  writeFileSync(
    join(directory, "failure.json"),
    JSON.stringify(report, null, 2),
  );
  return directory;
};
