/** A Cloudflare Worker that posts a repository's GitHub activity to Slack,
 * behind Durablehooks. It acts only on a delivery that Durablehooks signed
 * and that was verified as GitHub's, and never on a test event. Each
 * notification is claimed in D1 before it is posted, so concurrent
 * requests share a lease. A failure gives the claim back for retry. If
 * Slack accepted a post but its acknowledgement was lost, it can repeat. */
import { notification } from "./events.js";

const SLACK = "https://slack.com/api/chat.postMessage";
// Give Slack and D1 time to finish before a retry can take over.
const LEASE = 60_000;
const TIMEOUT = 10_000;
// Standard Webhooks' tolerance: an older or later signature is a replay.
const TOLERANCE = 300;
// Only Durablehooks' own identifiers, so a link built from them is ours.
const REQUEST_ID = /^req_[0-9A-HJKMNP-TV-Z]{26}$/;
const ENVIRONMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

// Only return fixed, actionable diagnostics to the delivery history.
const SLACK_ERRORS = new Set([
  "channel_not_found",
  "not_in_channel",
  "is_archived",
  "invalid_auth",
  "token_revoked",
  "missing_scope",
  "ratelimited",
  "thread_not_found",
]);
const encoder = new TextEncoder();
const reply = (status, text, headers) =>
  new Response(text ?? null, { status, headers });

function decode(base64) {
  try {
    return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/** The Standard Webhooks signature Durablehooks puts on each delivery:
 * an HMAC-SHA256 of `id.timestamp.body` over the raw bytes. */
async function verified(headers, body, key, seconds) {
  const id = headers.get("webhook-id");
  const time = headers.get("webhook-timestamp");
  if (!id || !time || !/^\d{1,12}$/.test(time)) return false;
  if (Math.abs(seconds - Number(time)) > TOLERANCE) return false;
  const prefix = encoder.encode(`${id}.${time}.`);
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix);
  signed.set(body, prefix.length);
  for (const entry of (headers.get("webhook-signature") ?? "").split(" ")) {
    if (!entry.startsWith("v1,")) continue;
    const signature = decode(entry.slice(3));
    if (
      signature &&
      (await crypto.subtle.verify("HMAC", key, signature, signed))
    )
      return true;
  }
  return false;
}

async function signingKey(secret) {
  if (typeof secret !== "string" || !secret.startsWith("whsec_"))
    return undefined;
  const bytes = decode(secret.slice(6));
  if (!bytes || bytes.length < 16) return undefined;
  return crypto.subtle.importKey(
    "raw",
    bytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

// Slack reads `&`, `<` and `>` as markup; escaped, text can never become a
// mention or a link.
const escape = (text) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function link(url, label) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:") return undefined;
  const href = parsed.href.replace(/[|<>]/g, (c) =>
    c === "|" ? "%7C" : c === "<" ? "%3C" : "%3E",
  );
  return `<${href}|${label}>`;
}

function inspect(env, requestId) {
  const environment = env.DURABLEHOOKS_ENVIRONMENT_ID;
  if (!requestId || !REQUEST_ID.test(requestId)) return undefined;
  if (typeof environment !== "string" || !ENVIRONMENT_ID.test(environment))
    return undefined;
  return `https://durablehooks.com/app/env/${environment}/requests/${requestId}`;
}

/** Post one message. Resolves to the message's `ts`, or to the Response
 * Durablehooks should be answered with: a failure, so it can be replayed. */
async function post(send, env, body) {
  let response;
  try {
    response = await send(SLACK, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body),
      // Workers cannot refuse a redirect outright; a manual one is a 3xx
      // below, and the token is never sent anywhere but Slack.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch {
    return reply(503, "Slack unreachable");
  }
  if (response.status === 429) {
    const wait = response.headers.get("retry-after");
    return reply(
      503,
      "Slack rate limited",
      wait && /^\d{1,5}$/.test(wait) ? { "retry-after": wait } : undefined,
    );
  }
  if (response.status >= 500) return reply(503, "Slack unavailable");
  if (response.status !== 200) return reply(502, "Slack refused the request");
  let result;
  try {
    result = await response.json();
  } catch {
    return reply(502, "Slack refused the request");
  }
  if (result?.ok !== true || typeof result.ts !== "string" || !result.ts) {
    const code = SLACK_ERRORS.has(result?.error) ? `: ${result.error}` : "";
    return reply(502, `Slack refused the message${code}`);
  }
  return result.ts;
}

/** Handle one request. `send` stands in for `fetch` to Slack and `now` for
 * the clock, so a test can run without either. */
export async function handle(request, env, send = fetch, now = Date.now) {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/github")
    return reply(404);
  const key = await signingKey(env.DURABLEHOOKS_SIGNING_SECRET);
  if (
    !key ||
    !env.DB ||
    typeof env.GITHUB_REPOSITORY !== "string" ||
    typeof env.SLACK_BOT_TOKEN !== "string" ||
    typeof env.SLACK_CHANNEL !== "string"
  )
    return reply(500, "Not configured");

  const body = new Uint8Array(await request.arrayBuffer());
  const { headers } = request;
  if (!(await verified(headers, body, key, Math.floor(now() / 1000))))
    return reply(401);
  // Chosen by whoever sent it, and signed with the source's real secret.
  if (headers.get("x-durablehooks-test") === "true") return reply(204);
  if (headers.get("x-durablehooks-verified") !== "true")
    return reply(403, "Not verified as GitHub's");

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return reply(400);
  }
  let message;
  try {
    message = notification(
      headers.get("x-github-event") ?? "",
      payload,
      env.GITHUB_REPOSITORY,
    );
  } catch {
    return reply(500, "Not configured");
  }
  if (message === null) return reply(204);

  const db = env.DB;
  const repository = env.GITHUB_REPOSITORY.toLowerCase();
  const id = JSON.stringify([repository, message.key]);
  const claim = crypto.randomUUID();
  const started = now();
  // One statement, so two instances cannot both take the same notification:
  // it is new, or an earlier claim on it expired without posting.
  const claimed = await db
    .prepare(
      `INSERT INTO notifications (key, claim, lease_until) VALUES (?1, ?2, ?3)
       ON CONFLICT (key) DO UPDATE SET claim = excluded.claim, lease_until = excluded.lease_until
       WHERE notifications.sent_at IS NULL AND notifications.lease_until <= ?4
       RETURNING claim`,
    )
    .bind(id, claim, started + LEASE, started)
    .first();
  if (!claimed) {
    const row = await db
      .prepare("SELECT sent_at FROM notifications WHERE key = ?1")
      .bind(id)
      .first();
    return row?.sent_at != null ? reply(204) : reply(503, "Already sending");
  }
  const release = () =>
    db
      .prepare(
        "DELETE FROM notifications WHERE key = ?1 AND claim = ?2 AND sent_at IS NULL",
      )
      .bind(id, claim)
      .run();

  let parent = null;
  let thread;
  let ts;
  try {
    if (message.threadKey) {
      thread = JSON.stringify([
        repository,
        env.SLACK_CHANNEL,
        message.threadKey,
      ]);
      parent = await db
        .prepare("SELECT ts FROM threads WHERE key = ?1")
        .bind(thread)
        .first();
    }
    // A recovery says a failure is over, so without one there is nothing to say.
    if (message.recovery && !parent) {
      await release();
      return reply(204);
    }
    const inspected = inspect(env, headers.get("x-durablehooks-request-id"));
    const links = [
      link(message.url, "Open on GitHub"),
      inspected && link(inspected, "Inspect webhook"),
    ].filter(Boolean);
    const text = [escape(message.text), links.join(" · ")]
      .filter(Boolean)
      .join("\n");
    ts = await post(send, env, {
      channel: env.SLACK_CHANNEL,
      text,
      ...(parent ? { thread_ts: parent.ts } : {}),
      unfurl_links: false,
      unfurl_media: false,
    });
  } catch (error) {
    await release().catch(() => {});
    throw error;
  }
  if (ts instanceof Response) {
    await release();
    return ts;
  }
  // Posted: from here a failure keeps the claim, which expires, rather than
  // inviting an immediate second post.
  const done = db
    .prepare(
      "UPDATE notifications SET sent_at = ?3, lease_until = NULL WHERE key = ?1 AND claim = ?2",
    )
    .bind(id, claim, now());
  await db.batch(
    thread && !parent
      ? [
          db
            .prepare("INSERT OR IGNORE INTO threads (key, ts) VALUES (?1, ?2)")
            .bind(thread, ts),
          done,
        ]
      : [done],
  );
  return reply(204);
}

export default {
  fetch(request, env) {
    return handle(request, env);
  },
};
