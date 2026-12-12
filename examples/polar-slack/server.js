/** A single-process receiver. Default to a private, offline sandbox. */
import { Database } from "bun:sqlite";
import { handler } from "./handler.js";

const live = process.env.MODE === "live";
const url = live ? process.env.SLACK_LIVE_URL : process.env.SLACK_SANDBOX_URL;
if (live && !url)
  throw new Error("Live mode requires a separate Slack webhook.");
if (url && !url.startsWith("https://hooks.slack.com/services/"))
  throw new Error("Expected a Slack incoming webhook.");
const secret = process.env.KEY_FILE
  ? (await Bun.file(process.env.KEY_FILE).text()).trim()
  : process.env.DURABLEHOOKS_SIGNING_SECRET;
const db = new Database(live ? "live.sqlite" : "sandbox.sqlite");
const post = async (text) => {
  if (!url) {
    console.log("[preview]", text);
    return;
  }
  const result = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!result.ok || (await result.text()).trim() !== "ok")
    throw new Error("Slack rejected the message");
};
Bun.serve({
  hostname: "127.0.0.1",
  port: 3000,
  maxRequestBodySize: 5 * 1024 * 1024,
  fetch: handler({ secret, db, post, live }),
});
console.log(
  "Listening on http://127.0.0.1:3000/polar",
  live ? "live" : url ? "sandbox" : "preview",
);
