/** Provider setup for people and MCP. Credentials never come from flags or tool input. */
import {
  Approval,
  Catalogue,
  ConnectionResult,
  Provider,
  SetupError,
  problem,
  Setup,
} from "@durablehooks/api/Providers";
import { Config, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  actedOnEnvironment,
  client,
  environment,
  sessionEnded,
  target,
  show,
} from "../Dh.ts";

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
    provider: Argument.Literals("provider", Provider.literals),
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
    const environmentId = yield* environment;
    const api = yield* client;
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
          "\nThen check dh routing.",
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
        ...(r.registered
          ? []
          : [
              r.instructions,
              "Set the signing secret with dh secrets set " + r.source,
            ]),
        "List signed examples with dh trigger " + r.source + " --list",
      ].join("\n"),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Prepare a verified Polar or GitHub source. Use --oauth to approve in a browser, or --register for unattended setup.",
  ),
);
