/**
 * Provider setup for people and MCP. Credentials never come from flags or
 * tool input.
 *
 * `dh connect stripe` or `dh connect custom --verify <preset>` enforce a preset on a new
 * source in the same write as its route, so nothing reaches the app
 * unchecked: until `dh secrets set` gives the source its secret, what it
 * is sent is held. Adding no check requires an explicit choice.
 */
import {
  Approval,
  Catalogue,
  ConnectionResult,
  Provider,
  SetupError,
  problem,
  Setup,
} from "@durablehooks/api/Providers";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import * as NextCommand from "../NextCommand.ts";
import * as Ingest from "../Ingest.ts";
import { Config, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { HttpClientError } from "effect/http";
import {
  actedOnEnvironment,
  client,
  dh,
  environment,
  sessionEnded,
  target,
  show,
} from "../Dh.ts";

// Keep the choice explicit all the way to the API, including "none".
export const Verification = Schema.Literals([...Presets.presetNames, "none"]);
export const noCheck =
  "No signature check added. Existing checks stay in effect. Authenticate new senders in your app.";

// A server predating protected connections cannot decode the new body.
// Ordinary input errors already arrive as typed failures with guidance.
export const connectError = <E>(error: E): E | SetupError =>
  HttpClientError.isHttpClientError(error) &&
  error.reason._tag === "StatusCodeError" &&
  error.reason.response.status === 400
    ? new SetupError({
        message:
          "The API rejected the connection format. Update the Durablehooks server and CLI together, or use Get started in the dashboard.",
      })
    : error;

export const setupInput = Effect.fn("Connections.setupInput")(function* (
  input: Omit<Setup, "token">,
  register: boolean,
  apiUrl: string,
) {
  if (register && !apiUrl.startsWith("https://"))
    return yield* new SetupError({
      message:
        "Automatic setup requires a hosted HTTPS API. Use manual setup here.",
    });
  const variable =
    input.provider === "github"
      ? "DURABLEHOOKS_GITHUB_TOKEN"
      : "DURABLEHOOKS_POLAR_TOKEN";
  const missing = () =>
    new SetupError({
      message:
        "Set " +
        variable +
        " in the process environment to register a webhook.",
    });
  const token = register
    ? yield* Config.Redacted(variable).pipe(Effect.mapError(missing))
    : undefined;
  if (token && !Schema.is(Setup.fields.token)(token)) return yield* missing();
  const payload = { ...input, ...(token ? { token } : {}) };
  const issue = problem(payload);
  if (issue) return yield* new SetupError({ message: issue });
  return payload;
});

export const providers = Command.make(
  "providers",
  {},
  Effect.fn(function* () {
    const api = yield* client;
    const result = yield* api.routing.providers({
      params: { environmentId: yield* environment },
    });
    yield* show(Catalogue, result, (rows) =>
      rows
        .map((row) =>
          [
            row.title + "  dh connect " + row.name,
            "  " + row.instructions,
            ...(row.oauth?.length
              ? [
                  "  Browser approval with --oauth (" +
                    row.oauth.join(", ") +
                    ")",
                ]
              : []),
            "  For unattended setup use " + row.token + " (" + row.scope + ")",
            "  Defaults  " + row.defaults.join(", "),
            "  Events    " + row.events.join(", "),
          ].join("\n"),
        )
        .join("\n\n"),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "List supported providers, events and setup requirements",
  ),
);

export const connect = Command.make(
  "connect",
  {
    provider: Argument.Literals("provider", [...Presets.presetNames, "custom"]),
    source: Flag.String("source").pipe(
      Flag.withDescription("Source name (defaults to provider)"),
      Flag.optional,
    ),
    destination: Flag.String("destination").pipe(
      Flag.withDescription("Existing or new destination name"),
      Flag.withDefault("app"),
    ),
    url: Flag.String("url").pipe(
      Flag.withDescription("New destination URL. Omit to reuse a destination."),
      Flag.optional,
    ),
    listen: Flag.Boolean("listen").pipe(
      Flag.withDescription("Deliver through dh listen"),
      Flag.withDefault(false),
    ),
    verify: Flag.Literals("verify", Verification.literals).pipe(
      Flag.withDescription(
        "For custom, require a signing preset or choose none to add no check.",
      ),
      Flag.optional,
    ),
    events: Flag.String("event").pipe(
      Flag.withDescription("Webhook event to subscribe to, repeatable"),
      Flag.atLeast(0),
    ),
    repository: Flag.String("repo").pipe(
      Flag.withDescription("GitHub owner/repository"),
      Flag.optional,
    ),
    mode: Flag.Literals("mode", ["sandbox", "production"]).pipe(
      Flag.withDescription("Polar environment"),
      Flag.optional,
    ),
    oauth: Flag.Boolean("oauth").pipe(
      Flag.withDescription(
        "Get a browser approval link without a provider token",
      ),
      Flag.withDefault(false),
    ),
    register: Flag.Boolean("register").pipe(
      Flag.withDescription(
        "Create the remote webhook using DURABLEHOOKS_POLAR_TOKEN or DURABLEHOOKS_GITHUB_TOKEN",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({
    provider,
    source,
    destination,
    url,
    listen,
    verify,
    events,
    repository,
    mode,
    register,
    oauth,
  }) {
    if (register && oauth)
      return yield* new SetupError({
        message: "Choose --oauth or --register.",
      });
    if (provider !== "custom" && Option.isSome(verify))
      return yield* new SetupError({
        message:
          "--verify is for dh connect custom. " +
          provider +
          " setup always verifies with its own preset.",
      });
    if (provider === "custom" && Option.isNone(verify))
      return yield* new SetupError({
        message:
          "Choose a signing method with --verify (" +
          Presets.presetNames.join(", ") +
          "). Use --verify none only if your app authenticates the sender or the source already has a check.",
      });
    const environmentId = yield* environment;
    const next = NextCommand.forEnvironment(environmentId, yield* dh);
    const load = next.loadDestination(destination);
    const listener =
      listen && load && next.target
        ? [
            "If your app verifies Durablehooks signatures, load the destination key before starting the app",
            load,
            "Keep one listener running for this environment",
            `dh listen ${next.target}`,
          ]
        : [];
    const help = (
      source: string,
      verify: Presets.PresetName,
      manual: boolean,
    ) => {
      const secret = next.setSecret(source);
      if (secret === undefined || next.trigger === undefined)
        return [next.manual];
      return [
        ...(manual
          ? ["If the secret is missing, set it in your terminal", secret]
          : []),
        ...listener,
        "Send a sandbox event from your provider to check the connection.",
        ...(Fixtures.forProvider(verify).length > 0
          ? [
              `List test events with dh trigger ${source} --list ${next.trigger}`,
            ]
          : []),
      ];
    };
    const api = yield* client;
    if (!Schema.is(Provider)(provider)) {
      const name =
        provider === "custom"
          ? Option.getOrUndefined(source)
          : Option.getOrElse(source, () => provider);
      const choice =
        provider === "custom" ? Option.getOrUndefined(verify) : provider;
      if (name === undefined || choice === undefined)
        return yield* new SetupError({
          message:
            "Use dh connect custom --source <name> --verify <preset> --url <url>.",
        });
      if (
        oauth ||
        register ||
        events.length ||
        Option.isSome(repository) ||
        Option.isSome(mode)
      )
        return yield* new SetupError({
          message: `Connect ${provider} with a URL or destination. Registration and event selection are available for Polar and GitHub.`,
        });
      const origin = yield* Ingest.originOf(api);
      const address = yield* Ingest.addressOf(
        api,
        environmentId,
        (yield* target).api.local,
      );
      const result = yield* api.routing
        .connect({
          params: { environmentId },
          payload: {
            target: {
              source: name,
              destination,
              ...(Option.isSome(url) ? { url: url.value } : {}),
              ...(listen ? { via: "listen" } : {}),
            },
            verify: choice,
          },
        })
        .pipe(Effect.mapError(connectError));
      yield* actedOnEnvironment(environmentId);
      return yield* show(
        Schema.Struct({
          endpoint: Schema.String,
          version: Schema.Number,
          verify: Verification,
        }),
        {
          endpoint: origin + "/in/" + address + "/" + name,
          version: result.version,
          verify: choice,
        },
        (r) =>
          [
            "Webhook URL: " + r.endpoint,
            ...(r.verify === "none"
              ? [noCheck, ...listener]
              : [
                  NextCommand.held(r.verify),
                  "Register this URL with the provider.",
                  ...help(name, r.verify, true),
                ]),
          ].join("\n"),
      );
    }
    const payload = yield* setupInput(
      {
        provider,
        source: Option.getOrElse(source, () => provider),
        destination,
        ...(Option.isSome(url) ? { url: url.value } : {}),
        ...(listen ? { via: "listen" } : {}),
        ...(events.length ? { events } : {}),
        ...(Option.isSome(repository) ? { repository: repository.value } : {}),
        ...(Option.isSome(mode) ? { sandbox: mode.value === "sandbox" } : {}),
      },
      register,
      (yield* target).api.url,
    );
    if (oauth) {
      const link = yield* api.routing.authorize({
        params: { environmentId },
        payload,
      });
      return yield* show(
        Approval,
        link,
        (approval) =>
          "Open this link in your signed-in browser within 10 minutes to approve " +
          provider +
          "\n" +
          approval.url +
          (next.target === undefined
            ? "\nCheck Connections in the same dashboard."
            : "\nThen check dh routing " + next.target),
      );
    }
    const result = yield* api.routing.setup({
      params: { environmentId },
      payload,
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(ConnectionResult, result, (r) =>
      [
        r.source +
          " → " +
          r.destination +
          "  " +
          (r.registered ? "Webhook registered" : "Manual setup"),
        r.endpoint,
        r.events.join(", "),
        ...(r.registered ? [] : [r.instructions]),
        ...help(r.source, r.provider, !r.registered),
      ].join("\n"),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Connect a signed webhook, for example dh connect stripe --url https://example.com/webhooks. For custom senders choose --source and --verify. Polar and GitHub also support --oauth and --register.",
  ),
);
