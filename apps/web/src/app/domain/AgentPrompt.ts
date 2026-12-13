/**
 * A short brief to take to a coding agent. Its only inputs from the
 * workspace are a known provider and, for a personal relay, its ID.
 * Never interpolate sender-controlled text, request data or ingest URLs.
 */
import { DestinationName } from "@durablehooks/routing/domain/Names";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PresetName, presetOf } from "@durablehooks/signatures/domain/Presets";
import { Schema } from "effect";

export const docs = {
  cli: "/docs/cli",
  signing: "/docs/signed-deliveries",
  local: "/docs/local-development",
} as const;

export interface Input {
  readonly origin: string;
  readonly source?: string | undefined;
  readonly relay?: EnvironmentId | undefined;
}

const isPreset = Schema.is(PresetName);
// dh 0.0.3 looks up fixtures under the signing scheme. Use synthetic
// bodies when the sender and destination schemes differ, so the prompt
// works even before the developer upgrades their CLI.
const examples: Partial<Record<PresetName, string>> = {
  stripe: "invoice.paid",
  polar: "subscription.active",
  github: `--data '{"ref":"refs/heads/main","repository":{"full_name":"example/app"}}'`,
  shopify: `--data '{"id":1001,"financial_status":"paid"}'`,
};

export const build = (input: Input): string => {
  const preset = isPreset(input.source) ? input.source : undefined;
  const source = preset ?? "sample";
  const provider = preset ? presetOf(preset).title + " " : "";
  const example = preset ? examples[preset] : undefined;
  const payload = example ?? `--data '{"type":"example.created"}'`;
  const stripe = preset === "stripe";
  const scheme = stripe || preset === "polar" ? "" : " --as standard-webhooks";
  const trigger = `dh trigger ${source} ${payload} --dev`;
  const variable = stripe
    ? "STRIPE_WEBHOOK_SECRET"
    : "DURABLEHOOKS_SIGNING_SECRET";
  return [
    `Build and test a ${provider}webhook handler in this project. Follow the app’s conventions and reuse an existing route if possible. Keep all tests on localhost with synthetic data.`,
    "",
    `1. Check dh dev --help. Adjust the port and path, then run dh dev ${source}${scheme} --to localhost:3000/webhooks --json. Check before replacing an existing target. Load signingKeyFile into ${variable} for the local process only. Never print or commit a key or put it in chat.`,
    stripe
      ? "2. Verify Stripe-Signature on the raw POST body using Stripe’s SDK. Reject invalid signatures before doing any work. Deduplicate by Stripe event ID."
      : "2. Verify the raw POST body and webhook-id, webhook-timestamp and webhook-signature with a Standard Webhooks library. Reject invalid signatures before doing any work. Deduplicate by webhook-id.",
    "3. Return 2xx only after the work succeeds or a durable queue accepts it. Queue slow work before the default 30 seconds runs out. Return an error for transient failures.",
    `4. Start the app. Run ${trigger} --repeat 2 --json and prove the action happened once. Run ${trigger} --fault tampered --json and check for rejection. Inspect with dh inspect latest --json. For a failed local delivery, fix the handler and run dh replay <dev_id> --json.`,
    "",
    "Report the route, status codes and evidence of duplicate handling. Ask me before connecting to a managed environment, changing routing or replaying a real event.",
    input.relay
      ? `For my machine, show me how to sign in to this dashboard with the CLI and run dh listen -e ${input.relay}. Leave the listener running while testing.`
      : "Tell me the path to use with my public HTTPS app URL. If the app is on localhost, use On my machine in Get started.",
    stripe
      ? "For managed delivery, Stripe-Signature alone does not prove delivery through Durablehooks. Verify the Standard Webhooks signature over the raw body, webhook-id and webhook-timestamp with the destination signing secret in DURABLEHOOKS_SIGNING_SECRET. To keep the Stripe SDK check too, use the new Stripe endpoint’s signing secret in STRIPE_WEBHOOK_SECRET. Reject either failed check before acting."
      : "For managed deliveries, replace the development key with the destination signing secret. The sender’s secret belongs in Durablehooks.",
    "",
    ...Object.values(docs).map((path) => input.origin + path),
  ].join("\n");
};

/** Only trusted identifiers and fixed instructions cross the clipboard boundary. */
export const setup = (
  environment: EnvironmentId,
  task: "receive" | "send" | "subscriber" | "destination" | "route",
  provider?: string,
) => {
  const purpose = {
    receive: "Receive webhooks in this app.",
    send: "Add outbound webhooks to this app using durablehooks/sdk. Identify the business event and publish only customer-visible fields after it commits. If the SDK is unavailable, POST JSON {recipient, id, type, data} to /v1/environments/{environmentId}/events with a server-side bearer token. Handle zero deliveries explicitly. Use the existing customer ID as recipient and a stable business event ID. Retry uncertain results with identical data and ID.",
    subscriber:
      "Set up a customer endpoint with dh subscribe. Reuse the app’s stable customer ID, ask which events it needs and verify delivery with a local receiver.",
    destination:
      "Implement a webhook destination in this app. Verify the Standard Webhooks signature over the raw body before processing, reject invalid signatures and deduplicate by webhook-id.",
    route:
      "Route verified GitHub activity to a github.notice subscriber. If Slack is configured, preview the repository and channel, check for an existing sender and plan a cutover without duplicate posts.",
  };
  const local =
    task === "receive" || task === "destination"
      ? build({ origin: "https://durablehooks.com", source: provider })
      : task === "route"
        ? "Test with a signed fixture locally. Verify that duplicates create one outgoing event and an invalid signature produces none."
        : "Follow the project's conventions. Use dh init send --help and a disposable local environment with synthetic data. Prove signed delivery, duplicate handling and recovery after a failed attempt. Report the changes and evidence.";
  return [
    purpose[task],
    local,
    "Target environment: " +
      environment +
      ". Use dh login for hosted access. Ask before connecting, changing routing, publishing, replaying or deploying. Never print, paste or commit credentials.",
  ].join("\n\n");
};

/** The destination name is validated routing data. Do not include its URL. */
export const endpoint = (environment: EnvironmentId, name: string) => {
  const task = name.includes(".") ? "subscriber" : "destination";
  return (
    setup(environment, task) +
    "\n\n" +
    (Schema.is(DestinationName)(name)
      ? "Use the existing endpoint named " +
        name +
        ". Do not replace it or change its subscriptions."
      : "Ask which endpoint to use.")
  );
};
