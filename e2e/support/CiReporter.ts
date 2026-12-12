/**
 * A failure's screen and assertion values can include a freshly minted API
 * key, device code or signing secret. Keep those in the local trace. On CI
 * print the journey and operation that failed without page or input data.
 */
import type { Reporter } from "e2e";

export const ciReporter: Reporter = {
  name: "journeys",
  interactive: true,
  onEvent(event) {
    if (event.type === "test-finished" && event.result.selected) {
      const { test, status, attempts } = event.result;
      const attempt = attempts.at(-1);
      const step = attempt?.steps
        .filter((step) => step.status !== "passed")
        .at(-1);
      console.log(status, test.file, test.title);
      if (attempt?.error) {
        const source = attempt.error.source ?? step?.source;
        console.error(
          attempt.error.code,
          step?.api ?? "journey",
          source ? `${source.file}:${source.line}` : test.file,
        );
      }
    } else if (event.type === "run-error") {
      console.error("Browser runner error", event.error.code);
    } else if (event.type === "run-finished") {
      console.log("Browser journeys", event.status);
    }
  },
};
