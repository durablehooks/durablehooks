/**
 * "Verify in your code": how a destination checks that a delivery came
 * from Durablehooks (docs/signatures.md, "Signing, when a delivery is
 * handed out"). Every delivery carries a signature in the Standard
 * Webhooks format (`webhook-id`, `webhook-timestamp`, `webhook-signature`),
 * made with the destination's own signing secret, so any Standard
 * Webhooks library checks it; but for a sender's own `webhook-*` that are
 * not a whole set, which go as sent with none of ours, and are refused as
 * anything that does not verify is.
 *
 * One snippet per language: the Standard Webhooks project's own library
 * where it publishes one (checked against its source: each takes the
 * secret with its `whsec_` prefix, the raw body and the headers, checks
 * the timestamp within five minutes, and accepts any of several
 * signatures, which is how a rolled secret overlaps), and the few lines of
 * HMAC where a reader would rather have none.
 *
 * Each names the variable to keep the secret in, and never holds the
 * secret: a snippet is copied into code, and code is committed.
 */

/** The variable every snippet reads the signing secret from. */
export const variable = "DURABLEHOOKS_SIGNING_SECRET";

export interface Snippet {
  /** Stable, for a key, a tab and a test. */
  readonly id: "node" | "python" | "go" | "ruby" | "hmac";
  readonly label: string;
  /** How to install the library, if it needs one. */
  readonly install: string | null;
  /** The code, which reads the secret from `variable`. */
  readonly code: string;
}

export const snippets: ReadonlyArray<Snippet> = [
  {
    id: "node",
    label: "Node.js",
    install: "npm install standardwebhooks",
    code: [
      'import { Webhook } from "standardwebhooks";',
      "",
      `const webhook = new Webhook(process.env.${variable});`,
      "",
      "// The raw body, exactly as it arrived: not parsed and written again.",
      "// Throws if the signature does not match or is too old.",
      "const event = webhook.verify(rawBody, {",
      '  "webhook-id": request.headers["webhook-id"],',
      '  "webhook-timestamp": request.headers["webhook-timestamp"],',
      '  "webhook-signature": request.headers["webhook-signature"],',
      "});",
    ].join("\n"),
  },
  {
    id: "python",
    label: "Python",
    install: "pip install standardwebhooks",
    code: [
      "import os",
      "from standardwebhooks.webhooks import Webhook",
      "",
      `webhook = Webhook(os.environ["${variable}"])`,
      "",
      "# The raw body, exactly as it arrived: not parsed and written again.",
      "# Raises if the signature does not match or is too old.",
      "event = webhook.verify(raw_body, {",
      '    "webhook-id": request.headers["webhook-id"],',
      '    "webhook-timestamp": request.headers["webhook-timestamp"],',
      '    "webhook-signature": request.headers["webhook-signature"],',
      "})",
    ].join("\n"),
  },
  {
    id: "go",
    label: "Go",
    install:
      "go get github.com/standard-webhooks/standard-webhooks/libraries/go",
    code: [
      "import (",
      '\t"io"',
      '\t"net/http"',
      '\t"os"',
      "",
      '\tstandardwebhooks "github.com/standard-webhooks/standard-webhooks/libraries/go"',
      ")",
      "",
      "func handle(w http.ResponseWriter, r *http.Request) {",
      `\twebhook, err := standardwebhooks.NewWebhook(os.Getenv("${variable}"))`,
      "\tif err != nil {",
      "\t\thttp.Error(w, err.Error(), http.StatusInternalServerError)",
      "\t\treturn",
      "\t}",
      "\tbody, _ := io.ReadAll(r.Body)",
      "\t// Fails if the signature does not match or is too old.",
      "\tif err := webhook.Verify(body, r.Header); err != nil {",
      "\t\thttp.Error(w, err.Error(), http.StatusUnauthorized)",
      "\t\treturn",
      "\t}",
      "}",
    ].join("\n"),
  },
  {
    id: "ruby",
    label: "Ruby",
    install: "gem install standardwebhooks",
    code: [
      "require 'standardwebhooks'",
      "",
      `webhook = StandardWebhooks::Webhook.new(ENV.fetch('${variable}'))`,
      "",
      "# The raw body, exactly as it arrived: not parsed and written again.",
      "# Raises StandardWebhooks::WebhookVerificationError if it does not match.",
      "event = webhook.verify(request.raw_post, {",
      "  'webhook-id' => request.headers['webhook-id'],",
      "  'webhook-timestamp' => request.headers['webhook-timestamp'],",
      "  'webhook-signature' => request.headers['webhook-signature'],",
      "})",
    ].join("\n"),
  },
  {
    id: "hmac",
    label: "No library",
    install: null,
    code: [
      'import { createHmac, timingSafeEqual } from "node:crypto";',
      "",
      "// The secret is whsec_ and then the key, in base64.",
      `const key = Buffer.from(process.env.${variable}.slice("whsec_".length), "base64");`,
      "",
      "export const verify = (rawBody, headers) => {",
      '  const id = headers["webhook-id"];',
      '  const timestamp = headers["webhook-timestamp"];',
      "  // Five minutes either way, as the libraries allow.",
      "  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;",
      "  // The body's bytes as they arrived, never turned into text first.",
      '  const expected = createHmac("sha256", key)',
      "    .update(`${id}.${timestamp}.`)",
      "    .update(rawBody)",
      '    .digest("base64");',
      "  // Several signatures while a secret is rolled: any one will do.",
      '  return headers["webhook-signature"].split(" ").some((entry) => {',
      '    const [version, signature] = entry.split(",");',
      "    return (",
      '      version === "v1" &&',
      "      signature.length === expected.length &&",
      "      timingSafeEqual(Buffer.from(signature), Buffer.from(expected))",
      "    );",
      "  });",
      "};",
    ].join("\n"),
  },
];
