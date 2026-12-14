/** A private, uncached page. Exchange the path-scoped browser cookie for
 * a bearer token only on the internal binding. Only a claim also requires the signed-in session. */
import * as Trial from "@durablehooks/api/Sandbox";
import { SandboxPage } from "../site/pages/SandboxPage.ts";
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
export const sandboxPath = "/inbox/sandbox";
export const runPath = sandboxPath + "/run";
const submitted = Schema.Struct({
  address: Guest.Address,
  action: Trial.Action,
  revision: Schema.NumberFromString,
});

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
    const key = Schema.decodeUnknownOption(Guest.Reader)(
      request.cookies[cookie],
    );
    const running =
      Option.isSome(address) && address.value.pathname === runPath;
    const sandbox =
      running ||
      (Option.isSome(address) && address.value.pathname === sandboxPath);
    const sending =
      Option.isSome(address) &&
      address.value.searchParams.get("view") === "send";
    const redirect = () =>
      HttpServerResponse.redirect(
        sandbox ? sandboxPath + (sending ? "?view=send" : "") : "/inbox",
        {
          status: 303,
          headers,
        },
      );
    const claim =
      Option.isSome(address) && address.value.pathname === Guest.offer;
    if (running && (request.method !== "POST" || Option.isNone(key)))
      return redirect();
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
        if (!claim && !running && request.method === "POST") return redirect();
        const inbox = yield* Schema.decodeUnknownEffect(Guest.Inbox)(
          yield* response.json,
        );
        if (sandbox) {
          const digest = Schema.decodeUnknownOption(Guest.Address)(
            inbox.url.split("/").at(-1),
          );
          if (Option.isNone(digest)) return yield* unavailable();
          const call = (action: Trial.Action, revision: number) =>
            api.execute(
              HttpClientRequest.post(Trial.path).pipe(
                HttpClientRequest.bearerToken(key.value),
                HttpClientRequest.setHeaders({
                  "x-sandbox-action": action,
                  "x-sandbox-revision": String(revision),
                }),
              ),
            );
          let problem = "";
          if (running) {
            const input = yield* HttpServerRequest.schemaBodyUrlParams(
              submitted,
            ).pipe(Effect.option);
            if (Option.isNone(input) || input.value.address !== digest.value)
              return HttpServerResponse.empty({ status: 409, headers });
            const done = yield* call(input.value.action, input.value.revision);
            if (done.status === 200) return redirect();
            if (done.status === 404) return redirect();
            problem =
              done.status === 429
                ? "Sandbox limit reached. Keep your URL to continue in a workspace."
                : done.status === 409
                  ? "The sandbox changed in another tab. Check the latest activity."
                  : "Couldn’t confirm the action. Check activity before retrying.";
          }
          const result = yield* call("status", 0);
          if (result.status !== 200) return yield* unavailable();
          const state = yield* Schema.decodeUnknownEffect(Trial.State)(
            yield* result.json,
          );
          const html = yield* HtmlServer.renderToHtml(
            SandboxPage,
            {
              state,
              sending,
              address: digest.value,
              signUpOpen,
              problem,
            },
            { budget: 0, static: true },
          ).pipe(
            Effect.flatMap(
              finished(
                "sandbox",
                '<script defer src="/assets/inbox.js"></script>',
              ),
            ),
          );
          // Native same-origin form POSTs need an Origin. no-referrer
          // makes browsers send "null", which the origin check refuses.
          return HttpServerResponse.text(html, {
            headers: { ...headers, "referrer-policy": "same-origin" },
            contentType: "text/html; charset=utf-8",
          });
        }
        if (claim) {
          const digest = Schema.decodeUnknownOption(Guest.Address)(
            inbox.url.split("/").at(-1),
          );
          if (Option.isNone(digest)) return yield* unavailable();
          // Only the fixed example topic crosses into setup. Claim must
          // remain available even if the optional exercise cannot be read.
          const sendDraft = yield* api
            .execute(
              HttpClientRequest.post(Trial.path).pipe(
                HttpClientRequest.bearerToken(key.value),
                HttpClientRequest.setHeaders({
                  "x-sandbox-action": "status",
                  "x-sandbox-revision": "0",
                }),
              ),
            )
            .pipe(
              Effect.flatMap((r) => r.json),
              Effect.flatMap(Schema.decodeUnknownEffect(Trial.State)),
              Effect.map((state) =>
                state.attempts.some((a) => a.app === "Subscriber"),
              ),
              Effect.orElseSucceed(() => false),
            );
          return yield* HttpServerResponse.json(
            {
              url: inbox.url,
              address: digest.value,
              ...(sendDraft ? { sendDraft } : {}),
            },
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
    if (running) return redirect();
    if (claim) return HttpServerResponse.empty({ status: 404, headers });
    if (sandbox && request.method === "GET")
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
