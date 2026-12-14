/** A private, uncached page. Exchange the path-scoped browser cookie for
 * a bearer token only on the internal binding. Only a claim also requires the signed-in session. */
import * as Guest from "@durablehooks/api/GuestInbox";
import { HtmlServer } from "@effect/ui/html";
import { WorkspacePage, View } from "../app/pages/WorkspacePage.ts";
import { DateTime, Effect, Option, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { analyticsTag } from "../Head.ts";
import { InboxPage } from "../site/pages/InboxPage.ts";
import { finished } from "../site/Render.ts";
import * as Security from "./Security.ts";
import { docsContentSecurityPolicy } from "./Site.ts";

const headers = {
  ...Security.forDocument(docsContentSecurityPolicy),
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex",
};
const cookie = "dh-guest-inbox";
export const workspacePath = "/inbox/workspace";
export const respond = Effect.fn("Inbox.respond")(
  function* (
    request: HttpServerRequest.HttpServerRequest,
    api: HttpClient.HttpClient,
    signUpOpen: boolean,
    analytics = false,
  ) {
    const page = (
      inbox: typeof Guest.Inbox.Type | null,
      problem = "",
      status = 200,
    ) =>
      HtmlServer.renderToHtml(
        InboxPage,
        { inbox, signUpOpen, problem },
        { budget: 0, static: true },
      ).pipe(
        Effect.flatMap(
          finished(
            "inbox",
            '<script defer src="/assets/inbox.js"></script>' +
              (analytics ? analyticsTag : ""),
          ),
        ),
        Effect.map((html) =>
          HttpServerResponse.text(html, {
            status,
            headers: inbox
              ? headers
              : { ...headers, "referrer-policy": "same-origin" },
            contentType: "text/html; charset=utf-8",
          }),
        ),
      );
    const address = HttpServerRequest.toURL(request);
    if (request.method !== "GET" && request.method !== "POST")
      return HttpServerResponse.empty({ status: 405, headers });
    if (
      request.method === "POST" &&
      (Option.isNone(address) ||
        request.headers["origin"] !== address.value.origin)
    )
      return HttpServerResponse.empty({ status: 403, headers });
    if (Option.isSome(address) && address.value.pathname === "/inbox/pair") {
      if (request.method !== "POST")
        return HttpServerResponse.empty({ status: 405, headers });
      const input = yield* HttpServerRequest.schemaBodyUrlParams(
        Guest.Pair,
      ).pipe(Effect.option);
      const invalid = () =>
        HttpServerResponse.text(
          "Invalid or expired code. Run dh inbox --pair again.",
          { status: 400, headers },
        );
      if (Option.isNone(input)) return invalid();
      const response = yield* api.execute(
        HttpClientRequest.post(Guest.pairPath).pipe(
          HttpClientRequest.bodyJsonUnsafe(input.value),
        ),
      );
      if (response.status !== 200) return invalid();
      const result = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ reader: Guest.Reader }),
      )(yield* response.json);
      return HttpServerResponse.redirect(workspacePath, {
        status: 303,
        headers,
      }).pipe(
        HttpServerResponse.setCookieUnsafe(cookie, result.reader, {
          httpOnly: true,
          secure: address.value.protocol === "https:",
          path: "/inbox",
          sameSite: "lax",
          maxAge: "1 hour",
        }),
      );
    }

    const workspace =
      Option.isSome(address) && address.value.pathname === workspacePath;
    const query = Option.isSome(address)
      ? address.value.searchParams
      : new URLSearchParams();
    const redirect = (suffix = "") =>
      HttpServerResponse.redirect(
        workspace ? workspacePath + suffix : "/inbox",
        { status: 303, headers },
      );
    const example =
      workspace &&
      request.method === "POST" &&
      (query.has("import") || query.has("example"));
    const record = Effect.fnUntraced(function* (reader: string) {
      const input = query.has("import")
        ? yield* HttpServerRequest.schemaBodyUrlParams(Guest.Example).pipe(
            Effect.option,
          )
        : Option.some({
            event: "invoice.paid",
            body: '{"type":"invoice.paid","id":"inv_217","amount":4200,"currency":"usd"}',
          });
      if (Option.isNone(input)) return redirect("?error=invalid");
      const result = yield* api.execute(
        HttpClientRequest.post(Guest.examplePath).pipe(
          HttpClientRequest.bearerToken(reader),
          HttpClientRequest.bodyJsonUnsafe(input.value),
        ),
      );
      return redirect(
        result.status === 200
          ? ""
          : result.status === 429
            ? "?error=full"
            : "?error=failed",
      );
    });
    const key = Schema.decodeUnknownOption(Guest.Reader)(
      request.cookies[cookie],
    );
    const claim =
      Option.isSome(address) && address.value.pathname === Guest.offer;
    if (claim && Option.isNone(key))
      return HttpServerResponse.empty({ status: 404, headers });
    const unavailable = () =>
      page(null, "We couldn’t reach your inbox. Try again shortly.", 503);
    if (Option.isSome(key)) {
      // A retry after a lost response must work even though preview access ended.
      if (claim && request.method === "POST") {
        const session = request.headers["cookie"] ?? "";
        const claimed = yield* api.execute(
          HttpClientRequest.post(Guest.claimPath).pipe(
            HttpClientRequest.setHeaders({
              "x-durablehooks-inbox": "claim",
              origin: request.headers["origin"] ?? "",
              cookie: session,
            }),
            HttpClientRequest.bodyJsonUnsafe({
              reader: key.value,
              address: request.headers["x-inbox-address"],
              environmentId: request.headers["x-environment-id"],
            }),
          ),
        );
        const answer = HttpServerResponse.empty({
          status: claimed.status,
          headers,
        });
        return claimed.status === 204
          ? answer.pipe(
              HttpServerResponse.setCookieUnsafe(cookie, "", {
                path: "/inbox",
                httpOnly: true,
                maxAge: 0,
              }),
            )
          : answer;
      }
      // Poll metadata only. Captures may contain large, private request bodies.
      const countOnly =
        !claim &&
        request.method === "GET" &&
        request.headers["accept"] === "application/json";
      const read = HttpClientRequest.get(Guest.path).pipe(
        HttpClientRequest.bearerToken(key.value),
      );
      const response = yield* api.execute(
        countOnly
          ? HttpClientRequest.setHeader(read, "x-durablehooks-inbox", "count")
          : read,
      );
      if (response.status === 200) {
        if (countOnly)
          return HttpServerResponse.text(yield* response.text, { headers });
        if (!claim && request.method === "POST")
          return example ? yield* record(key.value) : redirect();
        const inbox = yield* Schema.decodeUnknownEffect(Guest.Inbox)(
          yield* response.json,
        );
        if (claim) {
          const digest = Schema.decodeUnknownOption(Guest.Address)(
            inbox.url.split("/").at(-1),
          );
          if (Option.isNone(digest)) return yield* unavailable();
          return yield* HttpServerResponse.json(
            { url: inbox.url, address: digest.value },
            { headers },
          );
        }
        if (workspace) {
          const view = Option.getOrElse(
            Schema.decodeUnknownOption(View)(query.get("view")),
            () => "activity" as const,
          );
          const problem =
            query.get("error") === "invalid"
              ? "Check your JSON and try again. The limit is 8,192 characters."
              : query.get("error") === "failed"
                ? "Could not confirm the example. Check Activity before retrying."
                : "";
          const html = yield* HtmlServer.renderToHtml(
            WorkspacePage,
            {
              inbox,
              view,
              problem,
              signUpOpen,
              now: DateTime.toEpochMillis(yield* DateTime.now),
            },
            { budget: 0, static: true },
          ).pipe(
            Effect.flatMap(
              finished(
                "workspace",
                '<script type="module" src="/assets/inbox.js"></script>',
              ),
            ),
          );
          return HttpServerResponse.text(html, {
            contentType: "text/html; charset=utf-8",
            headers: { ...headers, "referrer-policy": "same-origin" },
          });
        }
        return yield* page(inbox);
      }
      if (response.status !== 404) return yield* unavailable();
    }
    if (claim) return HttpServerResponse.empty({ status: 404, headers });
    if (workspace && request.method === "GET")
      return HttpServerResponse.redirect("/start", { status: 303, headers });
    if (request.method === "GET") {
      if (request.headers["accept"] === "application/json")
        return HttpServerResponse.empty({ status: 404, headers });
      return yield* page(
        null,
        "Get a URL to receive test webhooks here for one hour. No account needed.",
      );
    }
    const ip = request.headers["cf-connecting-ip"];
    const response = yield* api.execute(
      HttpClientRequest.post(Guest.path).pipe(
        HttpClientRequest.setHeaders({
          "x-durablehooks-inbox": "create",
          ...(ip ? { "cf-connecting-ip": ip } : {}),
        }),
      ),
    );
    if (response.status === 429)
      return yield* page(
        null,
        "Too many inboxes from this network. Try again in an hour.",
        429,
      );
    if (response.status !== 201) return yield* unavailable();
    const { reader } = yield* Schema.decodeUnknownEffect(Guest.Created)(
      yield* response.json,
    );
    return (example ? yield* record(reader) : redirect()).pipe(
      HttpServerResponse.setCookieUnsafe(cookie, reader, {
        httpOnly: true,
        secure: Option.isSome(address) && address.value.protocol === "https:",
        sameSite: "lax",
        path: "/inbox",
        maxAge: "1 hour",
      }),
    );
  },
  Effect.catch(() =>
    Effect.succeed(
      HttpServerResponse.text("Could not load your inbox. Please retry.", {
        status: 503,
        headers,
      }),
    ),
  ),
);
