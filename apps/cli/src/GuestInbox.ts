/** The CLI remembers one temporary reader per API. No account token,
 * API key or selected environment is sent to the guest endpoints. */
import * as Guest from "@durablehooks/api/GuestInbox";
import { Console, Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as Credentials from "./Credentials.ts";
import { printable, printableText } from "./Printable.ts";
import { problem } from "./CommandResult.ts";
import { dh, show, target } from "./Dh.ts";

const request = Effect.fn("GuestInbox.request")(function* (
  req: HttpClientRequest.HttpClientRequest,
) {
  const http = yield* HttpClient.HttpClient;
  return yield* http.execute(req).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.mapError(() =>
      problem("Could not reach the inbox service. Check your API address."),
    ),
  );
});
const read = Effect.fn("GuestInbox.read")(function* (url: string) {
  const key = (yield* Credentials.load).inboxes?.[url];
  if (!key) return Option.none<typeof Guest.Inbox.Type>();
  const response = yield* request(
    HttpClientRequest.get(url + Guest.path).pipe(
      HttpClientRequest.bearerToken(key),
    ),
  );
  if (response.status === 404) return Option.none<typeof Guest.Inbox.Type>();
  if (response.status !== 200)
    return yield* problem("Could not read this inbox. Try again later.");
  return Option.some(
    yield* Schema.decodeUnknownEffect(Guest.Inbox)(yield* response.json).pipe(
      Effect.mapError(() => problem("Invalid inbox response.")),
    ),
  );
});

const create = Effect.fn("GuestInbox.create")(function* (url: string) {
  yield* Console.error("Creating a temporary inbox on " + url);
  const response = yield* request(
    HttpClientRequest.post(url + Guest.path).pipe(
      HttpClientRequest.setHeader("x-durablehooks-inbox", "create"),
    ),
  );
  if (response.status === 429)
    return yield* problem(
      "Too many temporary inboxes from here. Try again in an hour.",
    );
  if (response.status !== 201)
    return yield* problem("Could not create a temporary inbox on this API.");
  const { reader, ...inbox } = yield* Schema.decodeUnknownEffect(Guest.Created)(
    yield* response.json,
  ).pipe(Effect.mapError(() => problem("Invalid inbox response.")));
  yield* Credentials.modify((stored) => ({
    ...stored,
    inboxes: { ...stored.inboxes, [url]: reader },
  }));
  return inbox;
});
const Summary = Schema.Struct({
  url: Schema.String,
  expires: Schema.Number,
  count: Schema.Number,
});
export const initialize = Effect.gen(function* () {
  const { api } = yield* target;
  const found = yield* read(api.url);
  const inbox = Option.isSome(found) ? found.value : yield* create(api.url);
  yield* show(
    Summary,
    { url: inbox.url, expires: inbox.expires, count: inbox.requests.length },
    (value) => value.url,
  );
  if (!(yield* dh).json) {
    yield* Console.error(
      "Paste this URL into your service’s webhook settings and send a test event.\n" +
        inbox.requests.length +
        "/" +
        Guest.maxRequests +
        " requests · expires " +
        new Date(inbox.expires).toISOString() +
        "\nInspect with npx durablehooks inbox --guest" +
        (api.local ? " --local" : " (on this API)"),
    );
  }
});

export const inspect = Effect.gen(function* () {
  const found = yield* read((yield* target).api.url);
  if (Option.isNone(found))
    return yield* problem(
      "No active temporary inbox on this API. Run dh init receive.",
    );
  yield* show(Guest.Inbox, found.value, (inbox) =>
    [
      inbox.url,
      inbox.requests.length +
        "/" +
        Guest.maxRequests +
        " requests · expires " +
        new Date(inbox.expires).toISOString(),
      ...inbox.requests.map(
        (row) =>
          new Date(row.at).toISOString() +
          "  " +
          printable(row.contentType) +
          "\n" +
          printableText(row.body),
      ),
    ].join("\n"),
  );
});
