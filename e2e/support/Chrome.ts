/**
 * A real browser: headless Chrome, driven over the DevTools protocol with no
 * dependency.
 *
 * `Chrome.find` looks for Chrome where it is usually installed on macOS and
 * Linux, or at `DURABLEHOOKS_E2E_CHROME`. A journey that needs it is skipped
 * with a message when it is missing, unless `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`,
 * which makes a missing Chrome a failure.
 *
 * `Chrome.launch` is scoped: a temporary profile, the Chrome process tree
 * (supervised like any other), and the DevTools connection, all released
 * with the scope. If the scope closes with a failure, a screenshot of the
 * page is saved in the run directory first. The connection is Bun's own
 * `WebSocket`, held as a scoped resource: `effect/socket` reconnects a
 * dropped socket, and a DevTools session must not be silently replaced.
 *
 * A page can be given a virtual authenticator (`addAuthenticator`): a
 * passkey device of the protocol's own, built into the browser, that makes
 * and uses discoverable passkeys verifying their person, and says yes to
 * every sheet at once, as a person touching a fingerprint reader would.
 * It belongs to the page it was added to, and to this Chrome's profile:
 * another `launch` is another browser, with no passkeys.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Schema,
  type Scope,
  SubscriptionRef,
  Stream,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import type { ChildProcessSpawner } from "effect/process";
import { eventually, holds } from "./Eventually.ts";
import type { Ledger } from "./Ledger.ts";
import { RunDirectory } from "./RunDirectory.ts";
import * as Supervised from "./Supervised.ts";

const candidates = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
];

export type Found =
  | { readonly _tag: "Found"; readonly path: string }
  | { readonly _tag: "Missing"; readonly reason: string };

/** Where Chrome is, or why it was not found. Synchronous, for `test.skip`. */
export const find = (): Found => {
  const given = process.env["DURABLEHOOKS_E2E_CHROME"];
  if (given !== undefined && given !== "") {
    return existsSync(given)
      ? { _tag: "Found", path: given }
      : {
          _tag: "Missing",
          reason: `DURABLEHOOKS_E2E_CHROME is ${given}, and there is no file there.`,
        };
  }
  const path = candidates.find((candidate) => existsSync(candidate));
  return path === undefined
    ? {
        _tag: "Missing",
        reason: `Chrome was not found in any of: ${candidates.join(", ")}. Set DURABLEHOOKS_E2E_CHROME to its path.`,
      }
    : { _tag: "Found", path };
};

/** Whether a missing Chrome fails the run instead of skipping. */
export const required = () =>
  process.env["DURABLEHOOKS_E2E_REQUIRE_CHROME"] === "1";

export class ChromeError extends Schema.TaggedError<ChromeError>()(
  "ChromeError",
  {
    message: Schema.String,
  },
) {}

/** A virtual authenticator a page was given: the passkeys it holds. */
export interface Authenticator {
  /** How many passkeys it holds, for any site. */
  readonly passkeys: Effect.Effect<number, ChromeError>;
}

/** A request the page made, from the DevTools `Network` domain. */
export interface PageRequest {
  readonly method: string;
  readonly url: string;
}

export interface Page {
  readonly navigate: (url: string) => Effect.Effect<void, ChromeError>;
  /** Runs an expression in the page and returns its value. */
  readonly evaluate: (
    expression: string,
  ) => Effect.Effect<unknown, ChromeError>;
  /** Types into a field the way a person does: focus, value, `input`. */
  readonly fill: (
    selector: string,
    value: string,
  ) => Effect.Effect<void, ChromeError>;
  readonly click: (selector: string) => Effect.Effect<void, ChromeError>;
  /**
   * Clicks an element with the mouse, as a person does: the browser takes
   * it as a gesture of theirs, which some things (the clipboard) need.
   */
  readonly tap: (selector: string) => Effect.Effect<void, ChromeError>;
  /** Presses a key on the keyboard: `"/"`, `"Enter"`, `"ArrowDown"`, `"k"`. */
  readonly press: (
    key: string,
    modifiers?: { readonly ctrl?: boolean; readonly meta?: boolean },
  ) => Effect.Effect<void, ChromeError>;
  /** Types text into whatever has the focus, as a keyboard does. */
  readonly type: (text: string) => Effect.Effect<void, ChromeError>;
  /**
   * Draws the page as a window this wide and tall would: a desktop's
   * instead of the phone's it opens at (420 by 760).
   */
  readonly resize: (
    width: number,
    height: number,
  ) => Effect.Effect<void, ChromeError>;
  /** Lets the page read and write the clipboard, as a person can allow. */
  readonly allowClipboard: (origin: string) => Effect.Effect<void, ChromeError>;
  /** Waits until an element matches, and returns its text. */
  readonly shows: (
    selector: string,
    within?: Duration.Input,
  ) => Effect.Effect<string, ChromeError>;
  /** Waits until the page says this somewhere a person can read it. */
  readonly says: (
    text: string,
    within?: Duration.Input,
  ) => Effect.Effect<void, ChromeError>;
  /** The text of the first element that matches. */
  readonly text: (selector: string) => Effect.Effect<string, ChromeError>;
  /** The page's address now: its path and what follows it. */
  readonly address: Effect.Effect<string, ChromeError>;
  /** Every request the page has made since it was opened. */
  readonly requests: Effect.Effect<ReadonlyArray<PageRequest>>;
  /** Saves a screenshot in the run directory, and returns its path. */
  readonly screenshot: (name: string) => Effect.Effect<string, ChromeError>;
  /**
   * Gives the page a passkey device: a virtual authenticator, built in,
   * that verifies its person and answers every sheet at once.
   */
  readonly addAuthenticator: Effect.Effect<Authenticator, ChromeError>;
}

const Target = Schema.Array(
  Schema.Struct({
    type: Schema.String,
    webSocketDebuggerUrl: Schema.optionalKey(Schema.String),
  }),
);

interface Message {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message: string };
}

/** One DevTools connection, as a scoped resource. */
const connect = (url: string) =>
  Effect.gen(function* () {
    const pending = new Map<number, Deferred.Deferred<Message>>();
    const events: Array<Message> = [];
    const seen = yield* SubscriptionRef.make(0);
    let next = 0;

    const socket = yield* Effect.acquireRelease(
      Effect.callback<WebSocket, ChromeError>((resume) => {
        const ws = new WebSocket(url);
        ws.addEventListener("open", () => resume(Effect.succeed(ws)), {
          once: true,
        });
        ws.addEventListener(
          "error",
          () =>
            resume(
              Effect.fail(
                new ChromeError({ message: `Could not connect to ${url}.` }),
              ),
            ),
          { once: true },
        );
        ws.addEventListener("message", (event) => {
          const message = JSON.parse(String(event.data)) as Message;
          if (message.id !== undefined) {
            const waiting = pending.get(message.id);
            pending.delete(message.id);
            if (waiting !== undefined)
              Deferred.doneUnsafe(waiting, Exit.succeed(message));
          } else {
            events.push(message);
            Effect.runFork(SubscriptionRef.set(seen, events.length));
          }
        });
      }),
      (ws) => Effect.sync(() => ws.close()),
    );

    const send = (method: string, params: Record<string, unknown> = {}) =>
      Effect.gen(function* () {
        next += 1;
        const id = next;
        const answer = yield* Deferred.make<Message>();
        pending.set(id, answer);
        yield* Effect.sync(() =>
          socket.send(JSON.stringify({ id, method, params })),
        );
        const message = yield* Deferred.await(answer).pipe(
          Effect.timeoutOrElse({
            duration: "20 seconds",
            orElse: () =>
              Effect.fail(
                new ChromeError({ message: `${method} got no answer.` }),
              ),
          }),
        );
        if (message.error !== undefined) {
          return yield* new ChromeError({
            message: `${method}: ${message.error.message}`,
          });
        }
        return message.result ?? {};
      });

    /** The next event with this method, counted from now. */
    const nextEvent = (method: string, within: Duration.Input) => {
      const from = events.length;
      return SubscriptionRef.changes(seen).pipe(
        Stream.filter(() =>
          events.slice(from).some((event) => event.method === method),
        ),
        Stream.runHead,
        Effect.timeoutOrElse({
          duration: within,
          orElse: () =>
            Effect.fail(
              new ChromeError({
                message: `No ${method} within ${Duration.format(Duration.fromInputUnsafe(within))}.`,
              }),
            ),
        }),
        Effect.asVoid,
      );
    };

    return { send, events: Effect.sync(() => [...events]), nextEvent };
  });

/** Starts Chrome and opens one page. Everything is released with the scope. */
export const launch = Effect.fn("Chrome.launch")(function* (
  path: string,
): Effect.fn.Return<
  Page,
  ChromeError,
  Scope.Scope | ChildProcessSpawner.ChildProcessSpawner | Ledger | RunDirectory
> {
  const run = yield* RunDirectory;
  const screenshots = yield* run.directory("chrome-screenshots");
  const profile = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(run.path, "chrome-profile-"))),
    (directory) =>
      Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  );

  const chrome = yield* Supervised.start({
    name: "chrome",
    command: path,
    args: [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--window-size=420,760",
      "about:blank",
    ],
    env: Supervised.scrubbedEnvironment({}),
    marker: profile,
    polite: "SIGTERM",
    grace: "5 seconds",
  });
  const [, browserUrl = ""] = yield* chrome
    .line(/DevTools listening on (ws:\/\/\S+)/, "30 seconds")
    .pipe(
      Effect.mapError((error) => new ChromeError({ message: error.message })),
    );
  const origin = new URL(browserUrl.replace(/^ws:/, "http:")).origin;

  const targets = yield* HttpClient.get(`${origin}/json/list`).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Target)),
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError(
      (error) =>
        new ChromeError({ message: `DevTools targets: ${error.message}` }),
    ),
  );
  const pageUrl = targets.find(
    (target) => target.type === "page",
  )?.webSocketDebuggerUrl;
  if (pageUrl === undefined) {
    return yield* new ChromeError({ message: "Chrome opened no page." });
  }
  const cdp = yield* connect(pageUrl);
  yield* cdp.send("Page.enable");
  yield* cdp.send("Runtime.enable");
  yield* cdp.send("Network.enable");

  const evaluate = (expression: string) =>
    cdp
      .send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })
      .pipe(
        Effect.flatMap((result) => {
          const thrown = result["exceptionDetails"] as
            { readonly text?: string } | undefined;
          return thrown === undefined
            ? Effect.succeed(
                (result["result"] as { readonly value?: unknown } | undefined)
                  ?.value,
              )
            : Effect.fail(
                new ChromeError({
                  message: `${expression}: ${thrown.text ?? "threw"}`,
                }),
              );
        }),
      );

  const quoted = (text: string) => JSON.stringify(text);
  const element = (selector: string) =>
    `(() => { const e = document.querySelector(${quoted(selector)}); if (!e) throw new Error("no element " + ${quoted(selector)}); return e; })()`;

  const screenshot = (name: string) =>
    cdp.send("Page.captureScreenshot", { format: "png" }).pipe(
      Effect.flatMap((result) =>
        Effect.sync(() => {
          const file = join(
            screenshots,
            `${name.replace(/[^a-z0-9_-]+/gi, "-")}.png`,
          );
          writeFileSync(
            file,
            Buffer.from(
              typeof result["data"] === "string" ? result["data"] : "",
              "base64",
            ),
          );
          return file;
        }),
      ),
    );

  // A failing journey leaves a picture of what the page showed.
  yield* Effect.addFinalizer((exit) =>
    Exit.isFailure(exit)
      ? screenshot("on-failure").pipe(
          Effect.flatMap((file) =>
            Effect.logError(`Screenshot of the page: ${file}`),
          ),
          Effect.ignore,
        )
      : Effect.void,
  );

  const waitFor = <A>(
    what: string,
    look: Effect.Effect<unknown, ChromeError>,
    found: (seen: string) => A | undefined,
    within: Duration.Input,
  ) =>
    eventually(
      Effect.flatMap(look, (seen) => {
        const text = typeof seen === "string" ? seen : "";
        return Effect.map(
          holds(what, text, (shown) => found(shown) !== undefined),
          () => found(text) as A,
        );
      }),
      { what, within, every: "50 millis" },
    ).pipe(
      Effect.mapError((error) => new ChromeError({ message: error.message })),
    );

  /** What DevTools needs to know of a key to press it. */
  const keys: Record<
    string,
    { readonly code: string; readonly keyCode: number; readonly text?: string }
  > = {
    Enter: { code: "Enter", keyCode: 13, text: "\r" },
    Escape: { code: "Escape", keyCode: 27 },
    ArrowDown: { code: "ArrowDown", keyCode: 40 },
    ArrowUp: { code: "ArrowUp", keyCode: 38 },
    "/": { code: "Slash", keyCode: 191, text: "/" },
  };
  const press = (
    key: string,
    modifiers: { readonly ctrl?: boolean; readonly meta?: boolean } = {},
  ) => {
    const known = keys[key] ?? {
      code: `Key${key.toUpperCase()}`,
      keyCode: key.toUpperCase().charCodeAt(0),
      text: key,
    };
    const held =
      (modifiers.ctrl === true ? 2 : 0) + (modifiers.meta === true ? 4 : 0);
    const text = held === 0 ? known.text : undefined;
    const common = {
      key,
      code: known.code,
      windowsVirtualKeyCode: known.keyCode,
      modifiers: held,
    };
    return cdp
      .send("Input.dispatchKeyEvent", {
        ...common,
        type: text === undefined ? "rawKeyDown" : "keyDown",
        ...(text === undefined ? {} : { text }),
      })
      .pipe(
        Effect.andThen(
          cdp.send("Input.dispatchKeyEvent", { ...common, type: "keyUp" }),
        ),
        Effect.asVoid,
      );
  };
  const tap = (selector: string) =>
    Effect.gen(function* () {
      const box = (yield* evaluate(
        `(() => { const r = ${element(selector)}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
      )) as [number, number];
      const [x, y] = box;
      for (const type of ["mousePressed", "mouseReleased"]) {
        yield* cdp.send("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: "left",
          clickCount: 1,
        });
      }
    });

  const page: Page = {
    navigate: (url) =>
      Effect.gen(function* () {
        const loaded = yield* Effect.forkChild(
          cdp.nextEvent("Page.loadEventFired", "20 seconds"),
        );
        yield* cdp.send("Page.navigate", { url });
        yield* Fiber.join(loaded);
      }),
    evaluate,
    fill: (selector, value) =>
      evaluate(
        `(() => { const e = ${element(selector)}; e.focus(); e.value = ${quoted(value)}; e.dispatchEvent(new Event("input", { bubbles: true })); })()`,
      ).pipe(Effect.asVoid),
    click: (selector) =>
      evaluate(`${element(selector)}.click()`).pipe(Effect.asVoid),
    tap,
    press,
    type: (text) => cdp.send("Input.insertText", { text }).pipe(Effect.asVoid),
    resize: (width, height) =>
      cdp
        .send("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: false,
        })
        .pipe(Effect.asVoid),
    allowClipboard: (origin) =>
      cdp
        .send("Browser.grantPermissions", {
          origin,
          permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
        })
        .pipe(Effect.asVoid),
    shows: (selector, within = "15 seconds") =>
      waitFor(
        `${selector} to show`,
        // A marker in front tells an element with no text from none at all.
        evaluate(
          `(() => { const e = document.querySelector(${quoted(selector)}); return e ? "found:" + e.textContent : ""; })()`,
        ),
        (seen) => (seen.startsWith("found:") ? seen.slice(6) : undefined),
        within,
      ),
    says: (text, within = "15 seconds") =>
      waitFor(
        `the page to say "${text}"`,
        evaluate(`document.body.innerText`),
        (seen) => (seen.includes(text) ? true : undefined),
        within,
      ).pipe(Effect.asVoid),
    address: Effect.map(
      evaluate(`location.pathname + location.search`),
      String,
    ),
    text: (selector) =>
      Effect.map(evaluate(`${element(selector)}.textContent`), String),
    requests: Effect.map(cdp.events, (events) =>
      events
        .filter((event) => event.method === "Network.requestWillBeSent")
        .map((event) => {
          const request = event.params?.["request"] as {
            readonly method: string;
            readonly url: string;
          };
          return { method: request.method, url: request.url };
        }),
    ),
    screenshot,
    addAuthenticator: Effect.gen(function* () {
      yield* cdp.send("WebAuthn.enable");
      const added = yield* cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });
      const authenticatorId = added["authenticatorId"];
      if (typeof authenticatorId !== "string") {
        return yield* new ChromeError({
          message: "WebAuthn.addVirtualAuthenticator gave no authenticator.",
        });
      }
      return {
        passkeys: cdp
          .send("WebAuthn.getCredentials", { authenticatorId })
          .pipe(
            Effect.map((result) =>
              Array.isArray(result["credentials"])
                ? result["credentials"].length
                : 0,
            ),
          ),
      };
    }),
  };
  return page;
});
