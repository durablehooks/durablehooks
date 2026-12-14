/** A private, uncached page. Exchange the path-scoped browser cookie for
 * a bearer token only on the internal binding. Only a claim also requires the signed-in session. */
import * as Trial from "@durablehooks/api/Sandbox";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { WorkspacePage, View } from "../app/pages/WorkspacePage.ts";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import * as Fresh from "@durablehooks/fixtures/Fresh";
import * as Guest from "@durablehooks/api/GuestInbox";
import { HtmlServer } from "@effect/ui/html";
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
export const sandboxPath = "/inbox/workspace";
export const runPath = sandboxPath + "/run";
const submitted = Schema.Struct({
  address: Guest.Address,
  action: Trial.Action,
  revision: Schema.NumberFromString,
  ...Trial.Config.fields,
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
    if (Option.isSome(address) && address.value.pathname === "/inbox/pair") {
      if (request.method !== "POST")
        return HttpServerResponse.empty({ status: 405, headers });
      const input = yield* HttpServerRequest.schemaBodyUrlParams(
        Guest.Pair,
      ).pipe(Effect.option);
      const invalid = () =>
        HttpServerResponse.text(
          "Invalid or expired code. Run dh sandbox pair again.",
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
      return HttpServerResponse.redirect(sandboxPath, {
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
    const key = Schema.decodeUnknownOption(Guest.Reader)(
      request.cookies[cookie],
    );
    const running =
      Option.isSome(address) && address.value.pathname === runPath;
    const sandbox =
      running ||
      (Option.isSome(address) && address.value.pathname === sandboxPath);
    const params = Option.isSome(address)
      ? address.value.searchParams
      : new URLSearchParams();
    const view = Option.getOrElse(
      Schema.decodeUnknownOption(View)(params.get("view")),
      () => "activity" as const,
    );
    const target = Schema.decodeUnknownOption(EnvironmentId)(
      params.get("environment"),
    );
    const importing =
      sandbox && !running && request.method === "POST" && params.has("import");
    const redirect = () =>
      HttpServerResponse.redirect(
        sandbox
          ? sandboxPath + (view === "activity" ? "" : "?view=" + view)
          : "/inbox",
        { status: 303, headers },
      );
    const workspace = Effect.fnUntraced(function* (anonymous?: {
      reader: typeof Guest.Reader.Type;
      inbox: typeof Guest.Inbox.Type;
    }) {
      const environment = Option.getOrNull(target);
      const call = (
        action: Trial.Action,
        revision: number,
        config?: Trial.Config,
      ) => {
        const req = HttpClientRequest.post(Trial.path).pipe(
          HttpClientRequest.setHeaders({
            "x-sandbox-action": action,
            "x-sandbox-revision": String(revision),
            ...(config ? { "x-workspace-config": "1" } : {}),
            ...(environment
              ? {
                  "x-workspace-environment": environment,
                  cookie: request.headers["cookie"] ?? "",
                  origin: Option.isSome(address) ? address.value.origin : "",
                }
              : { authorization: "Bearer " + anonymous?.reader }),
          }),
        );
        return api.execute(
          config ? HttpClientRequest.bodyJsonUnsafe(req, config) : req,
        );
      };
      const status = yield* call("status", 0);
      if (status.status !== 200)
        return HttpServerResponse.empty({ status: status.status, headers });
      if (params.has("exists"))
        return HttpServerResponse.empty({ status: 204, headers });
      const state = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          ...Trial.State.fields,
          url: Schema.optionalKey(Schema.String),
        }),
      )(yield* status.json);
      const url = anonymous?.inbox.url ?? state.url ?? "";
      const digest = yield* Schema.decodeUnknownEffect(Guest.Address)(
        url.split("/").at(-1),
      );
      let problem = "";
      let config = state.config;
      if (running) {
        if (request.method !== "POST")
          return HttpServerResponse.empty({ status: 405, headers });
        const input = yield* HttpServerRequest.schemaBodyUrlParams(
          submitted,
        ).pipe(Effect.option);
        if (Option.isNone(input))
          problem =
            "Use valid JSON up to 8,192 characters and a valid event name.";
        else {
          const {
            address: displayed,
            revision,
            action,
            ...draft
          } = input.value;
          if (displayed !== digest)
            return HttpServerResponse.empty({ status: 409, headers });
          const done = yield* call(action, revision, draft);
          if (done.status === 200) {
            if (!environment && action === "configure" && params.has("save"))
              return HttpServerResponse.redirect(
                signUpOpen ? "/app/sign-up" : "/app",
                { status: 303, headers },
              );
            const next = action === "configure" ? view : "activity";
            return HttpServerResponse.redirect(
              sandboxPath +
                "?view=" +
                next +
                (environment ? "&environment=" + environment : ""),
              { status: 303, headers },
            );
          }
          problem =
            done.status === 429
              ? "Test limit reached. You can still inspect events."
              : done.status === 409
                ? "This workspace changed. Refresh before trying again."
                : "Could not confirm the change. Refresh activity before retrying.";
        }
      }
      if (importing) {
        const draft = yield* HttpServerRequest.schemaBodyUrlParams(
          Schema.Struct({
            provider: Trial.Provider,
            event: Trial.Topic,
            body: Trial.Config.fields.body,
          }),
        ).pipe(Effect.option);
        if (Option.isSome(draft)) config = { ...config, ...draft.value };
        else
          problem =
            "Couldn’t import the payload. Choose JSON up to 8,192 characters.";
      } else if (params.has("provider") || (!state.revision && !environment)) {
        const provider = Option.getOrElse(
          Schema.decodeUnknownOption(Trial.Provider)(params.get("provider")),
          () => "stripe" as const,
        );
        const available = Fixtures.forProvider(provider);
        const fixture =
          available.find((f) => f.event === params.get("event")) ??
          available[0];
        if (fixture) {
          const built = fixture.build(
            Fresh.make(
              yield* DateTime.now,
              crypto.getRandomValues(new Uint8Array(1024)),
            ),
          );
          config = {
            ...config,
            provider,
            event: fixture.event,
            body: JSON.stringify(
              yield* Schema.decodeUnknownEffect(
                Schema.fromJsonString(Schema.Json),
              )(built.body),
              null,
              2,
            ),
          };
        }
      }
      if (anonymous && params.has("capture")) {
        const position = Schema.decodeUnknownOption(Schema.NumberFromString)(
          params.get("capture"),
        );
        const body = Option.isSome(position)
          ? anonymous.inbox.requests[
              anonymous.inbox.requests.length - position.value
            ]?.body
          : undefined;
        if (body && Schema.is(Trial.Config.fields.body)(body))
          config = { ...config, body };
        else problem = "This capture is unavailable or too large to edit.";
      }
      const html = yield* HtmlServer.renderToHtml(
        WorkspacePage,
        {
          state: { ...state, config },
          url,
          address: digest,
          environment,
          view,
          requests: anonymous?.inbox.requests ?? [],
          signUpOpen,
          problem,
          now: DateTime.toEpochMillis(yield* DateTime.now),
        },
        { budget: 0, static: true },
      ).pipe(
        Effect.flatMap(
          finished(
            "workspace",
            '<script defer src="/assets/inbox.js"></script>',
          ),
        ),
      );
      return HttpServerResponse.text(html, {
        headers: { ...headers, "referrer-policy": "same-origin" },
        contentType: "text/html; charset=utf-8",
      });
    });
    if (sandbox && params.has("environment"))
      return Option.isSome(target)
        ? yield* workspace()
        : HttpServerResponse.empty({ status: 404, headers });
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
              ...(request.headers["x-keep-revision"]
                ? { revision: Number(request.headers["x-keep-revision"]) }
                : {}),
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
        if (!claim && !running && !importing && request.method === "POST")
          return redirect();
        const inbox = yield* Schema.decodeUnknownEffect(Guest.Inbox)(
          yield* response.json,
        );
        if (sandbox) return yield* workspace({ reader: key.value, inbox });
        if (claim) {
          const digest = Schema.decodeUnknownOption(Guest.Address)(
            inbox.url.split("/").at(-1),
          );
          if (Option.isNone(digest)) return yield* unavailable();
          // Only the revision and subscriber flag reach the account prompt.
          // Keeping just the URL still works when the test object is unavailable.
          const trial = yield* api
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
              Effect.orElseSucceed(() => null),
            );
          return yield* HttpServerResponse.json(
            {
              url: inbox.url,
              address: digest.value,
              ...(trial?.revision
                ? {
                    revision: trial.revision,
                    sendDraft: trial.attempts.some(
                      (a) => a.app === "Subscriber",
                    ),
                  }
                : {}),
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
    const created = yield* Schema.decodeUnknownEffect(Guest.Created)(
      yield* response.json,
    );
    return (
      importing
        ? yield* workspace({ reader: created.reader, inbox: created })
        : redirect()
    ).pipe(
      HttpServerResponse.setCookieUnsafe(cookie, created.reader, {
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
