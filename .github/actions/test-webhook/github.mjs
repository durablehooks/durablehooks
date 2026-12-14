// Example GitHub receiver. Verify the original bytes before parsing the push.
import { createHmac, timingSafeEqual } from "node:crypto";

export default async function receive(request, response) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const digest = createHmac("sha256", process.env.DURABLEHOOKS_SIGNING_SECRET)
    .update(body)
    .digest("hex");
  const expected = Buffer.from("sha256=" + digest);
  const received = Buffer.from(request.headers["x-hub-signature-256"] ?? "");
  if (
    received.length !== expected.length ||
    !timingSafeEqual(received, expected)
  ) {
    response.writeHead(401).end();
    return;
  }
  const push =
    request.url === "/webhooks" &&
    request.headers["x-github-event"] === "push" &&
    JSON.parse(body).repository;
  response.writeHead(push ? 204 : 422).end();
}
