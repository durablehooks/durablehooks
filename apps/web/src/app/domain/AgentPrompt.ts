/**
 * **Copy agent prompt**, on Get started: the text a person pastes into a
 * coding agent so it builds the route in their app that takes this
 * environment's webhooks. It says what to build (a route that takes the
 * webhook, checks our signature, acknowledges durable acceptance), where webhooks come
 * from, our signature check in the words "Verify in your code" uses
 * (`VerifySnippets.ts`, whole, not rewritten), and where the docs are.
 *
 * It names the variable the signing secret is read from
 * (`VerifySnippets.variable`) and never holds a secret, a key or a token:
 * a prompt is pasted into tools and kept in their history. A test fails
 * anything shaped like one.
 */
import * as VerifySnippets from "./VerifySnippets.ts";

/** The docs pages the prompt links to, under the dashboard's origin. */
export const docs = {
  signing: "/docs/signed-deliveries",
  quickstart: "/docs/quickstart",
  receiving: "/docs/receiving",
} as const;

export interface Input {
  /** Where the webhooks are sent, the source's path included. */
  readonly address: string;
  /** The source they come from: `hello`, `stripe`. */
  readonly source: string;
  /** The dashboard's origin, which serves the docs: `https://example.com`. */
  readonly origin: string;
}

const fenced = (language: string, code: string): string =>
  ["```" + language, code, "```"].join("\n");

/** The prompt, whole. */
export const build = (input: Input): string => {
  const snippetSections = VerifySnippets.snippets.map((snippet) =>
    [
      `### ${snippet.label}`,
      snippet.install === null ? null : fenced("sh", snippet.install),
      fenced(snippet.id === "hmac" ? "js" : snippet.id, snippet.code),
    ]
      .filter((line) => line !== null)
      .join("\n\n"),
  );
  return [
    "Add a webhook endpoint to this app that receives webhooks from Durablehooks.",
    "",
    "## What to build",
    "",
    "- A POST route, such as `/webhooks`, that reads the request's raw body, exactly as it arrived, before any JSON parsing.",
    `- Check the signature on every request before acting on it, with the signing secret read from the environment variable \`${VerifySnippets.variable}\`. Answer 401 when it does not verify.`,
    "- Answer 2xx only after the work has succeeded or a durable queue has accepted it. Queue slow work before the destination timeout (30 seconds by default). Return an error on transient failure so delivery can be retried.",
    "- The same delivery can arrive more than once: use the `webhook-id` header to skip one already handled.",
    `- Do not put the secret in code or in any committed file; add \`${VerifySnippets.variable}\` to the app's example environment file with an empty value.`,
    "",
    "## Test in this project",
    "",
    `- Check dh dev --help first. Install instructions: ${input.origin}/docs/cli#install-the-cli.`,
    "- With the development CLI, run `dh dev sample --as standard-webhooks --to localhost:3000/webhooks --json` using the app’s port and path. Use its signingKeyFile only for local testing. Use the destination signing secret for managed deliveries.",
    "- Run `dh trigger --dev --data '{}' --repeat 2 --json` with a representative synthetic payload, then check that a duplicate has no second effect. Test rejection with `--fault tampered`.",
    "- Inspect attempts with `dh inspect latest --json`. Keep payloads and secrets private. Ask before connecting to a hosted environment or replaying a real delivery.",
    "",
    "## Where webhooks come from",
    "",
    `Senders post to ${input.address}, the source \`${input.source}\`. Durablehooks forwards each to the app's route and signs it in the Standard Webhooks format: the headers \`webhook-id\`, \`webhook-timestamp\` and \`webhook-signature\`.`,
    "",
    "## Checking the signature",
    "",
    "Use the snippet for this app's language:",
    "",
    ...snippetSections.flatMap((section) => [section, ""]),
    "## Docs",
    "",
    `- Signed deliveries: ${input.origin}${docs.signing}`,
    `- Receiving webhooks: ${input.origin}${docs.receiving}`,
    `- Quickstart: ${input.origin}${docs.quickstart}`,
    "",
    "When it is done, tell me the route's path, so I can give its URL to Durablehooks.",
  ].join("\n");
};
