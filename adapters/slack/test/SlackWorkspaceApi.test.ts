/**
 * The control plane's view of the Slack app, against a server on this
 * machine standing in for Slack's Web API: `auth.test` names the workspace
 * and bot; `conversations.list` is asked for public and private channels,
 * archived left out, as a form with the bot token in the header, page
 * after page by cursor, and no more than `maxPages` pages, which then says
 * the list is not complete; membership and privacy are read; and a refusal
 * (`missing_scope`) or an answer of the wrong shape fails as `Slack` does,
 * with the token in no failure.
 */
import { afterAll, beforeAll, describe, expect } from "bun:test";
import {
  SlackRejected,
  SlackUnavailable,
} from "@durablehooks/notices/application/Slack";
import { SlackWorkspace } from "@durablehooks/notices/application/SlackWorkspace";
import {
  ChannelListing,
  ListedChannel,
  SlackIdentity,
} from "@durablehooks/notices/domain/SlackChannels";
import { it } from "@durablehooks/testing/it";
import { Effect, Redacted, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import * as SlackWorkspaceApi from "../src/SlackWorkspaceApi.ts";

const token = "xoxb-1111-2222-secrettoken";

interface Seen {
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly form: Record<string, string>;
}

let server: ReturnType<typeof Bun.serve>;
let seen: Array<Seen> = [];

/** How the stand-in answers, by the call; a test sets it. */
let answer: (seen: Seen) => Response = () => Response.json({ ok: true });

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const call: Seen = {
        path: new URL(request.url).pathname,
        headers: Object.fromEntries(request.headers),
        form: Object.fromEntries(new URLSearchParams(await request.text())),
      };
      seen.push(call);
      if (call.headers["authorization"] !== `Bearer ${token}`) {
        return Response.json({ ok: false, error: "invalid_auth" });
      }
      return answer(call);
    },
  });
});

afterAll(async () => {
  await server.stop(true);
});

/** Uses the adapter once against the stand-in, answering as `answering` does. */
const using = <A, E>(
  answering: (seen: Seen) => Response,
  f: (workspace: SlackWorkspace["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    seen = [];
    answer = answering;
    return yield* Effect.result(f(yield* SlackWorkspace));
  }).pipe(
    Effect.provide(
      SlackWorkspaceApi.layer({
        token: Redacted.make(token),
        apiUrl: new URL(`http://127.0.0.1:${server.port}/api/`),
      }),
    ),
    Effect.provide(FetchHttpClient.layer),
  );

/** A channel as Slack lists it. */
const slackChannel = (
  id: string,
  name: string,
  more: Record<string, boolean> = {},
) => ({
  id,
  name,
  is_private: false,
  is_member: true,
  is_archived: false,
  ...more,
});

describe("SlackWorkspaceApi", () => {
  it.live("names the workspace and the bot from auth.test", () =>
    Effect.gen(function* () {
      const result = yield* using(
        () =>
          Response.json({
            ok: true,
            url: "https://engines.slack.com/",
            team: "Analytical Engines",
            user: "durablehooks",
            team_id: "T0ENGINES1",
            user_id: "U0BOT00001",
            bot_id: "B0BOT00001",
          }),
        (workspace) => workspace.identity,
      );

      expect(result).toEqual(
        Result.succeed(
          new SlackIdentity({
            team: "Analytical Engines",
            teamId: "T0ENGINES1",
            url: "https://engines.slack.com/",
            bot: "durablehooks",
            botId: "B0BOT00001",
          }),
        ),
      );
      expect(seen.map((call) => call.path)).toEqual(["/api/auth.test"]);
      expect(seen[0]?.headers["traceparent"]).toBeUndefined();
    }),
  );

  it.live(
    "lists public and private channels, not archived, page by page, by name, with membership",
    () =>
      Effect.gen(function* () {
        const result = yield* using(
          (call) =>
            call.form["cursor"] === undefined
              ? Response.json({
                  ok: true,
                  channels: [
                    slackChannel("C0GROWTH01", "growth"),
                    slackChannel("C0OUTSIDE1", "random", { is_member: false }),
                  ],
                  response_metadata: { next_cursor: "page-2" },
                })
              : Response.json({
                  ok: true,
                  channels: [
                    slackChannel("G0ALERTS01", "alerts", { is_private: true }),
                    // Slack leaves these out when asked; one that slipped
                    // through is left out here.
                    slackChannel("C0ARCHIVE1", "old", { is_archived: true }),
                  ],
                  response_metadata: { next_cursor: "" },
                }),
          (workspace) => workspace.channels,
        );

        expect(result).toEqual(
          Result.succeed(
            new ChannelListing({
              channels: [
                new ListedChannel({
                  id: "G0ALERTS01",
                  name: "alerts",
                  private: true,
                  member: true,
                }),
                new ListedChannel({
                  id: "C0GROWTH01",
                  name: "growth",
                  private: false,
                  member: true,
                }),
                new ListedChannel({
                  id: "C0OUTSIDE1",
                  name: "random",
                  private: false,
                  member: false,
                }),
              ],
              complete: true,
            }),
          ),
        );
        expect(seen.map((call) => [call.path, call.form])).toEqual([
          [
            "/api/conversations.list",
            {
              types: "public_channel,private_channel",
              exclude_archived: "true",
              limit: String(SlackWorkspaceApi.pageSize),
            },
          ],
          [
            "/api/conversations.list",
            {
              types: "public_channel,private_channel",
              exclude_archived: "true",
              limit: String(SlackWorkspaceApi.pageSize),
              cursor: "page-2",
            },
          ],
        ]);
        expect(seen[0]?.headers["content-type"]).toContain(
          "application/x-www-form-urlencoded",
        );
        for (const call of seen) {
          expect(JSON.stringify(call.form)).not.toContain("secrettoken");
        }
      }),
  );

  it.live(
    "reads no more than its pages, and says the list is not complete",
    () =>
      Effect.gen(function* () {
        let page = 0;
        const result = yield* using(
          () => {
            page += 1;
            return Response.json({
              ok: true,
              channels: [slackChannel(`C0PAGE000${page}`, `page-${page}`)],
              response_metadata: { next_cursor: `after-${page}` },
            });
          },
          (workspace) => workspace.channels,
        );

        expect(seen).toHaveLength(SlackWorkspaceApi.maxPages);
        expect(
          Result.map(result, (listing) => [
            listing.channels.length,
            listing.complete,
          ]),
        ).toEqual(Result.succeed([SlackWorkspaceApi.maxPages, false]));
      }),
  );

  it.live(
    "an app without the read scopes is refused, Slack failing may be asked again, and neither repeats the token",
    () =>
      Effect.gen(function* () {
        const scopes = yield* using(
          () => Response.json({ ok: false, error: "missing_scope" }),
          (workspace) => workspace.channels,
        );
        const busy = yield* using(
          () => Response.json({ ok: false, error: "ratelimited" }),
          (workspace) => workspace.identity,
        );
        const odd = yield* using(
          () => Response.json({ ok: true, channels: "none" }),
          (workspace) => workspace.channels,
        );

        expect(scopes).toEqual(
          Result.fail(
            new SlackRejected({ status: 200, reason: "missing_scope" }),
          ),
        );
        expect(busy).toEqual(
          Result.fail(
            new SlackUnavailable({
              status: 200,
              retryAfterSeconds: null,
              reason: "ratelimited",
            }),
          ),
        );
        expect(odd).toEqual(
          Result.fail(
            new SlackUnavailable({
              status: 200,
              retryAfterSeconds: null,
              reason: "Slack's answer to conversations.list could not be read",
            }),
          ),
        );
        for (const result of [scopes, busy, odd]) {
          expect(JSON.stringify(result)).not.toContain("secrettoken");
        }
      }),
  );
});
