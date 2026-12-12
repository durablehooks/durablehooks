/** A loopback destination for dh listen. Alternate between failure and
 * success so the journey can exercise both replay and automatic retry.
 * No credentials or network access to Slack are needed. */
import { testDb } from "./test-db.js";
import { handle } from "./worker.js";

const { KEY_FILE, GITHUB_REPOSITORY, DURABLEHOOKS_ENVIRONMENT_ID } = Bun.env;
if (!KEY_FILE || !GITHUB_REPOSITORY || !DURABLEHOOKS_ENVIRONMENT_ID)
  throw new Error(
    "Set KEY_FILE, GITHUB_REPOSITORY and DURABLEHOOKS_ENVIRONMENT_ID",
  );

const db = testDb();
let calls = 0;
let posts = 0;
const preview = async () => {
  calls++;
  if (calls % 2 === 1) return new Response(null, { status: 503 });
  posts++;
  return Response.json({
    ok: true,
    ts: `1700000000.${String(posts).padStart(6, "0")}`,
  });
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const file = Bun.file(KEY_FILE);
    if (!(await file.exists())) return new Response(null, { status: 503 });
    const response = await handle(
      request,
      {
        DB: db,
        DURABLEHOOKS_SIGNING_SECRET: (await file.text()).trim(),
        DURABLEHOOKS_ENVIRONMENT_ID,
        GITHUB_REPOSITORY,
        SLACK_BOT_TOKEN: "xoxb-preview",
        SLACK_CHANNEL: "C0123456789",
      },
      preview,
    );
    console.log(
      `HTTP ${response.status} · ${calls} Slack calls · ${posts} posts`,
    );
    return response;
  },
});
console.log(`Listening at ${server.url.origin}/github`);
