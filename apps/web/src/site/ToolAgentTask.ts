/** Only the public fixture registry supplies event names. A prompt never takes a request, URL or secret. */
import { examples, providers } from "./ToolEvents.ts";

const setup =
  "Follow https://durablehooks.com/docs/local-development.md with a loopback handler, synthetic data and a test database. Disable external actions. Load signingKeyFile privately. Never print or commit keys or use hosted credentials.";
const report =
  "Report HTTP statuses, application changes and repeatable commands. Say what you could not verify.";

export const localTask = [
  "Find this project's webhook handler, provider and event. Ask if unclear.",
  setup,
  "Use dh dev with --json. Run dh trigger with --dev for every test. For signed events, check that a request sent with --fault tampered is rejected without side effects. Send a valid event with --repeat 2 and check that it succeeds twice but applies the business action only once.",
  report,
].join("\n\n");

export const exampleTask = (value: string, scenario: string) => {
  const example = examples.find((item) => item.value === value);
  if (!example) return localTask;
  const { provider, fixture } = example;
  const trigger = "dh trigger " + provider + " " + fixture.event + " --dev";
  const fault =
    scenario === "expired" && provider === "stripe"
      ? "stale"
      : scenario === "changed"
        ? "tampered"
        : undefined;
  return [
    "Test " +
      providers[provider].title +
      " " +
      fixture.event +
      " in this project's webhook handler. Find the local route and port or ask if unclear.",
    setup,
    "Adapt dh dev " +
      provider +
      " --to localhost:3000/webhooks --json to the project's actual port and route.",
    ...(fault
      ? [
          "Run " +
            trigger +
            " --fault " +
            fault +
            ". Confirm the " +
            (fault === "stale" ? "expired timestamp" : "changed body") +
            " is rejected without side effects.",
        ]
      : []),
    "Run " +
      trigger +
      " --repeat 2. Check that both valid deliveries succeed and the intended action happens only once.",
    report,
  ].join("\n\n");
};
