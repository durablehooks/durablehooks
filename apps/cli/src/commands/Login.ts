/**
 * `dh login`: signs in to a hosted API through the browser (OAuth device
 * authorization, `DeviceSignIn.ts`), stores the session, makes that API
 * current, and selects the environment plain commands act on: the one
 * selected before, else the only one, else one the person picks. An
 * account with nowhere to work yet is given a workspace and an environment.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { DisplayName } from "@durablehooks/tenancy/domain/Workspace";
import { Console, Effect, flow, Option, Redacted, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import * as Browser from "../Browser.ts";
import * as Choose from "../Choose.ts";
import * as Credentials from "../Credentials.ts";
import * as DeviceSignIn from "../DeviceSignIn.ts";
import {
  type ApiClient,
  clientFor,
  dh,
  noApi,
  printJson,
  rememberedApi,
} from "../Dh.ts";
import * as Ingest from "../Ingest.ts";
import * as Selection from "../Selection.ts";
import * as Stopping from "../Stopping.ts";
import * as TenancyFormat from "../TenancyFormat.ts";

/** What `dh login --json` prints. `signedIn` is false where sign-in is off. */
const LoginResult = Schema.Struct({
  apiUrl: Schema.String,
  signedIn: Schema.Boolean,
  email: Schema.NullOr(Schema.String),
  environment: Schema.NullOr(Environment),
});

const personal = DisplayName.make("Personal");
const production = DisplayName.make("production");

/**
 * The environment plain commands should act on after signing in, doing
 * what `Selection.afterLogin` says. `note` says what was done, or why
 * nothing was selected.
 */
const chooseAfterLogin = Effect.fnUntraced(function* (
  api: ApiClient,
  previous: EnvironmentId | undefined,
) {
  const workspaces = yield* api.workspaces.list();
  const all = yield* Choose.everyEnvironment(api, workspaces);
  const plan = Selection.afterLogin(workspaces, all, previous);
  switch (plan._tag) {
    case "CreateWorkspace": {
      const workspace = yield* api.workspaces.create({
        payload: { name: personal },
      });
      const created = yield* api.environments.create({
        params: { workspaceId: workspace.id },
        payload: { name: production },
      });
      return {
        picked: Option.some<Selection.Placed>({
          workspace,
          environment: created,
        }),
        note: `Created the workspace ${workspace.name} and its environment ${created.name}.`,
      };
    }
    case "CreateEnvironment": {
      const created = yield* api.environments.create({
        params: { workspaceId: plan.workspace.id },
        payload: { name: production },
      });
      return {
        picked: Option.some<Selection.Placed>({
          workspace: plan.workspace,
          environment: created,
        }),
        note: `Created the environment ${created.name} in ${plan.workspace.name}.`,
      };
    }
    case "Nowhere":
      return {
        picked: Option.none<Selection.Placed>(),
        note: "None of your workspaces has an environment. Create one with `dh environments create <name> -w <workspace>`.",
      };
    case "Picked":
      return { picked: Option.some(plan.placed), note: "" };
    case "Ask": {
      const chosen = yield* Choose.ask(plan.all);
      return {
        picked: chosen,
        note: Option.isSome(chosen)
          ? ""
          : "You have several environments, and none is selected. Choose one with `dh use`.",
      };
    }
  }
});

export const login = Command.make(
  "login",
  {
    noBrowser: Flag.Boolean("no-browser").pipe(
      Flag.withDescription(
        "Only print the address to approve the sign-in at; do not open a browser",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({ noBrowser }) {
    const root = yield* dh;
    const known = yield* rememberedApi;
    if (Option.isNone(known)) {
      return yield* noApi;
    }
    const where = known.value;

    const anonymous = yield* clientFor(where.url, Option.none());
    const who = yield* anonymous.session.whoami().pipe(
      Effect.map(Option.some),
      Effect.catchTag("Unauthorized", () => Effect.succeed(Option.none())),
    );
    if (Option.isSome(who) && who.value._tag === "Anyone") {
      const said = `Sign-in is off on ${where.url}: there is nothing to sign in to. Commands work without it.`;
      if (!root.json) {
        return yield* Console.log(said);
      }
      yield* Console.error(said);
      return yield* printJson(LoginResult, {
        apiUrl: where.url,
        signedIn: false,
        email: null,
        environment: null,
      });
    }

    const code = yield* DeviceSignIn.requestCode(where.url);
    yield* Console.error(
      [
        "To sign in, open this address and approve the code:",
        "",
        `  ${code.verification_uri_complete}`,
        "",
        `  Code: ${DeviceSignIn.formatCode(code.user_code)}`,
        "",
      ].join("\n"),
    );
    if (!noBrowser && !(yield* Browser.open(code.verification_uri_complete))) {
      yield* Console.error(
        "The browser could not be opened. Open the address yourself.",
      );
    }
    yield* Console.error("Waiting for approval. Press Ctrl-C to stop.");

    const token = yield* DeviceSignIn.awaitApproval(where.url, code).pipe(
      Stopping.untilCtrlC("Stopped waiting. Nothing was stored."),
    );
    const email = yield* DeviceSignIn.accountOf(where.url, token);
    const previous = (yield* Credentials.load).sessions[where.url]?.environment;
    const signedIn = yield* clientFor(where.url, Option.some(token));
    const { picked, note } = yield* chooseAfterLogin(signedIn, previous);

    yield* Credentials.modify(
      flow(
        Credentials.withSession(where.url, {
          token: Redacted.value(token),
          email,
          ...Option.match(picked, {
            onNone: () => ({}),
            onSome: (placed) => ({ environment: placed.environment.id }),
          }),
        }),
        Credentials.withCurrent(where.url),
      ),
    );

    if (root.json) {
      if (note !== "") {
        yield* Console.error(note);
      }
      return yield* printJson(LoginResult, {
        apiUrl: where.url,
        signedIn: true,
        email,
        environment: Option.match(picked, {
          onNone: () => null,
          onSome: (placed) => placed.environment,
        }),
      });
    }
    const lines = [`Signed in to ${where.url} as ${email}.`];
    if (note !== "") {
      lines.push(note);
    }
    if (Option.isSome(picked)) {
      lines.push(
        "",
        TenancyFormat.inUse({
          ...picked.value,
          ingest: yield* Ingest.baseOf(signedIn, picked.value.environment.slug),
        }),
        "",
        `Commands now act on ${picked.value.environment.name}. \`dh use\` changes that; --local or \`dh use local\` goes to the local stack.`,
      );
    }
    yield* Console.log(lines.join("\n"));
  }),
).pipe(
  Command.withDescription(
    "Sign in through the browser, and make this API the one commands go to",
  ),
);
