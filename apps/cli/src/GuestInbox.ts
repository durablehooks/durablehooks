/** The CLI remembers one temporary reader per API. Only an explicit keep
 * request sends an account session alongside the private reader. */
import * as Guest from "@durablehooks/api/GuestInbox";
import { Console, Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as Credentials from "./Credentials.ts";
import { printable, printableText } from "./Printable.ts";
import { problem } from "./CommandResult.ts";
import { createHash } from "node:crypto";
import { dh, show, target, environmentOf } from "./Dh.ts";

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
    {
      url: inbox.url,
      expires: inbox.expires,
      count: Guest.requestCount(inbox.requests),
    },
    (value) => value.url,
  );
  if (!(yield* dh).json) {
    yield* Console.error(
      "Paste this URL into your service’s webhook settings and send a test event.\n" +
        Guest.requestCount(inbox.requests) +
        "/" +
        Guest.maxRequests +
        " requests · expires " +
        new Date(inbox.expires).toISOString() +
        "\nInspect with npx durablehooks inbox --guest" +
        (api.local
          ? " --local"
          : " (on this API)\nAfter dh login, keep future traffic only: dh inbox --keep -e <environment-id>"),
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
      Guest.requestCount(inbox.requests) +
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

export const keep = Effect.fn("GuestInbox.keep")(function* (guest: boolean) {
  const where = yield* target;
  if (
    guest ||
    where.environment._tag !== "Named" ||
    where.credential._tag !== "Session"
  )
    return yield* problem(
      "Run dh login, then dh inbox --keep -e <environment-id> without --guest or an API key.",
    );
  const environmentId = yield* environmentOf(where);
  const url = where.api.url;
  const reader = (yield* Credentials.load).inboxes?.[url];
  if (!reader)
    return yield* problem(
      "No temporary inbox on this API. Run dh init receive.",
    );
  const address = Guest.Address.make(
    createHash("sha256").update(reader).digest("base64url"),
  );
  yield* Console.error(
    "Keeping future requests only on " + url + " in " + environmentId,
  );
  const response = yield* request(
    HttpClientRequest.post(url + Guest.claimPath).pipe(
      HttpClientRequest.bearerToken(where.credential.token),
      HttpClientRequest.setHeader("x-durablehooks-inbox", "claim"),
      HttpClientRequest.bodyJsonUnsafe({ environmentId, reader, address }),
    ),
  );
  if (response.status !== 204)
    return yield* problem(
      response.status === 404
        ? "Inbox expired or already kept elsewhere."
        : "Could not keep this URL. Check login and environment access.",
    );
  const source = Guest.sourceOf(address);
  yield* show(
    Schema.Struct({ environmentId: Schema.String, source: Schema.String }),
    { environmentId, source },
    () =>
      "Kept as " +
      source +
      ". Previous test requests remain private and expire on schedule.",
  );
});

/** Only an interactive terminal may expose the short-lived reader exchange. */
export const pair = Effect.fn("GuestInbox.pair")(function* () {
  if ((yield* dh).json || !process.stdout.isTTY)
    return yield* problem(
      "Run dh inbox --pair in an interactive terminal without --json.",
    );
  const { api } = yield* target;
  const token = (yield* Credentials.load).inboxes?.[api.url];
  if (!token) return yield* problem("Run dh init receive first.");
  const response = yield* request(
    HttpClientRequest.post(api.url + Guest.pairPath).pipe(
      HttpClientRequest.bearerToken(token),
    ),
  );
  if (response.status !== 200)
    return yield* problem(
      "No active temporary inbox. Run dh init receive first.",
    );
  const result = yield* Schema.decodeUnknownEffect(Guest.Pair)(
    yield* response.json,
  );
  yield* Console.log(
    "Open CLI & agents in your temporary dashboard and enter this code. It grants access to private requests once and expires in five minutes.\n" +
      result.code,
  );
});
