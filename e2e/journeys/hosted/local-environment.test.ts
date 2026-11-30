/**
 * A new person connects their own machine to their local environment,
 * reading every command off the dashboard.
 *
 * The documented promises (docs/definition.md, "Local environment";
 * docs/relay.md, section 1, "Watchers"; the docs' local development page):
 * - The environment menu always offers the person's own local environment,
 *   under "Linked from a machine", before it exists; picking it makes it
 *   and opens it.
 * - Its Overview shows the steps to connect a machine, each command written
 *   for this environment and this stack: sign `dh` in, point it at the
 *   environment, apply a config with a destination `via: "listen"`, and
 *   `dh listen`. Routing through the machine, once applied, is marked done.
 * - When `dh listen` connects, the page says the machine is online without
 *   a reload, at once rather than at presence's half-minute read: who is
 *   listening is pushed to the page.
 *
 * The commands are run exactly as the page prints them, with one addition:
 * `--no-browser` on `dh login`, since the person's browser here is the
 * journey's own Chrome, sent to the address `dh` prints.
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import * as Chrome from "../../support/Chrome.ts";
import * as Dh from "../../support/Dh.ts";
import { inChrome, press, submit } from "../../support/InChrome.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Owner from "../../support/Owner.ts";
import { Accounts } from "../../support/World.ts";

/** A command as the page prints it, as the words `dh` is given. */
const argsOf = (command: string): ReadonlyArray<string> => {
  const [program, ...args] = command.trim().split(/\s+/);
  expect(program).toBe("dh");
  return args;
};

/** The command a step of the page gives to copy. */
const commandOf = (page: Chrome.Page, step: string) =>
  page.shows(`[data-step=${step}] [data-slot=command] pre`);

inChrome(
  "a new person picks their local environment, runs the commands it shows, and sees their machine connect without a reload",
  (chromePath) =>
    Effect.scoped(
      Effect.gen(function* () {
        const hosted = yield* HostedStack;
        const email = yield* (yield* Accounts).next;
        const dh = yield* Dh.make({ local: yield* OpenStack });
        const page = yield* Chrome.launch(chromePath);

        // A new person, in the workspace made for them.
        yield* page.navigate(`${hosted.webUrl}/app/sign-up`);
        yield* page.says("Create your account");
        yield* submit(page, { name: "Ines", email, password: Owner.password });
        yield* page.says("Send your first webhook", "30 seconds");

        // The menu offers their local environment before it exists.
        const trigger = 'button[aria-label^="Environment:"]';
        yield* page.click(trigger);
        yield* page.says("Linked from a machine");
        expect(yield* page.shows("[data-slot=new-local]")).toContain(
          "not connected",
        );
        yield* page.click("[data-slot=new-local]");

        // Picking it makes it and opens it, on the steps.
        yield* page.says("Connect your machine", "30 seconds");
        const address = yield* page.address;
        const environment = /\/app\/env\/(env_[0-9A-Z]{26})/.exec(address)?.[1];
        expect(environment).toBeDefined();
        expect(yield* page.shows("[data-slot=machine-status]")).toBe(
          "not connected",
        );

        // 1. Sign dh in, to the API this dashboard talks to.
        const login = yield* commandOf(page, "login");
        expect(login).toBe(`dh login --api-url ${hosted.apiUrl}`);
        const signingIn = yield* dh.start(...argsOf(login), "--no-browser");
        const [device = ""] = yield* signingIn.line(
          /\S+\/device\?user_code=[A-Z0-9]+/,
          "30 seconds",
        );
        yield* page.navigate(device);
        yield* page.says("Sign in the CLI?");
        yield* press(page, "Approve");
        yield* page.says("The CLI is signed in");
        expect(yield* signingIn.finished).toBe(0);

        // Back on the steps.
        yield* page.navigate(`${hosted.webUrl}/app/env/${environment}`);
        yield* page.says("Connect your machine", "30 seconds");

        // 2. Point dh at this environment.
        const use = yield* commandOf(page, "use");
        expect(use).toMatch(/^dh use [0-9a-hjkmnp-tv-z]{12}$/);
        const used = yield* dh.run(...argsOf(use));
        expect(used.code).toBe(0);
        expect(used.stdout).toContain(environment ?? "");

        // 3. The config, as shown, and dh apply. The step is then done.
        const config = yield* page.shows(
          "[data-step=route] [data-slot=file] pre",
        );
        expect(config).toContain('via: "listen"');
        yield* dh.write("durablehooks.config.ts", `${config}\n`);
        const apply = yield* commandOf(page, "route");
        // It names the environment, so it cannot reach another's routing.
        expect(apply).toMatch(/^dh apply -e env_[0-9A-Z]+$/);
        expect((yield* dh.run(...argsOf(apply))).code).toBe(0);
        yield* page.shows("[data-step=route][data-done=true]", "10 seconds");

        // 4. dh listen. The page is told, and says so well inside the half
        // minute presence is otherwise read in.
        const listen = yield* commandOf(page, "listen");
        expect(listen).toMatch(/^dh listen -e env_[0-9A-Z]+$/);
        const listening = yield* dh.start(...argsOf(listen));
        yield* listening.line(/^Listening to /, "30 seconds");
        yield* page.shows(
          "[data-slot=machine-status] [data-tone=success]",
          "10 seconds",
        );
        expect(yield* page.shows("[data-slot=machine-status]")).toContain(
          "online",
        );
        // The steps give way to the ordinary screen.
        yield* page.says("Send your first webhook", "10 seconds");
      }),
    ),
);
