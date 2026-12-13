/** A private, uncached page. Exchange the path-scoped browser cookie for
 * a bearer token only on the internal binding. Only a claim also requires the signed-in session. */
import * as Guest from "@durablehooks/api/GuestInbox";
import { HtmlServer } from "@effect/ui/html";
import { Effect, Option, Schema } from "effect";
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
const redirect = () =>
  HttpServerResponse.redirect("/inbox", { status: 303, headers });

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
            headers,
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
      const response = yield* api.execute(
        HttpClientRequest.get(Guest.path).pipe(
          HttpClientRequest.bearerToken(key.value),
        ),
      );
      if (response.status === 200) {
        if (!claim && request.method === "POST") return redirect();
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
        if (request.headers["accept"] === "application/json")
          return HttpServerResponse.text(String(inbox.requests.length), {
            headers,
          });
        return yield* page(inbox);
      }
      if (response.status !== 404) return yield* unavailable();
    }
    if (claim) return HttpServerResponse.empty({ status: 404, headers });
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
    return redirect().pipe(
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
