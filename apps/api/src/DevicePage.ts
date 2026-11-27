/**
 * The page `dh login` sends a person to: `GET /device`. They sign in there
 * if they are not already, compare the code with the one in their terminal,
 * and approve or deny it. Approving gives the waiting CLI a session of its
 * own.
 *
 * It is a stopgap until the dashboard exists, so it is one self-contained
 * document: inline style, one inline script, no fonts, images or scripts
 * from anywhere. The script talks only to the sign-in system's endpoints on
 * this origin, with the browser's session cookie. Every value that comes
 * from the server or the address is written with `textContent`.
 *
 * It is served outside the API's `Authentication` middleware, because it is
 * how a person signs in. The approval it holds must not be clickable from
 * inside someone else's page, so it refuses to be framed, and its policy
 * allows only this response's own style and script, by a nonce made for
 * each response.
 */
import { Effect } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpServerResponse } from "effect/http";

/** The page's colours, spacing and type, from `docs/mockups/dashboard.html`. */
const style = `
:root {
  --dh-bg: #ffffff;
  --dh-subtle: #fafafa;
  --dh-hover: #f5f5f5;
  --dh-border: #eaeaea;
  --dh-border-strong: #d4d4d4;
  --dh-text: #171717;
  --dh-text-2: #666666;
  --dh-text-3: #8f8f8f;
  --dh-primary: #171717;
  --dh-primary-fg: #ffffff;
  --dh-link: #0068d6;
  --dh-good: #0aac23;
  --dh-bad: #dc3c3d;
  --dh-sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --dh-mono: ui-monospace, "SF Mono", Menlo, monospace;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --dh-bg: #0a0a0a;
    --dh-subtle: #111111;
    --dh-hover: #1a1a1a;
    --dh-border: #242424;
    --dh-border-strong: #383838;
    --dh-text: #ededed;
    --dh-text-2: #a1a1a1;
    --dh-text-3: #707070;
    --dh-primary: #ededed;
    --dh-primary-fg: #0a0a0a;
    --dh-link: #52a8ff;
  }
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; min-height: 100%; }
body {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 32px 20px;
  background: radial-gradient(circle at 50% 0, var(--dh-subtle), var(--dh-bg) 60%);
  background-color: var(--dh-bg);
  font-family: var(--dh-sans);
  font-size: 13px;
  line-height: 1.5;
  color: var(--dh-text);
  -webkit-font-smoothing: antialiased;
}
main { width: 100%; max-width: 340px; text-align: center; }
.mark {
  width: 40px;
  height: 40px;
  border-radius: 11px;
  margin: 0 auto 20px;
  background: var(--dh-primary);
  color: var(--dh-primary-fg);
  display: grid;
  place-items: center;
}
h1 {
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.03em;
  margin: 0 0 6px;
}
h1:focus { outline: none; }
p { color: var(--dh-text-2); margin: 0 0 24px; }
form { margin: 0; text-align: left; }
label {
  display: block;
  font-size: 12px;
  font-weight: 500;
  color: var(--dh-text-2);
  margin: 0 0 4px;
}
input {
  width: 100%;
  height: 40px;
  border: 1px solid var(--dh-border);
  border-radius: 8px;
  padding: 0 12px;
  font: inherit;
  font-size: 14px;
  background: var(--dh-bg);
  color: var(--dh-text);
  margin: 0 0 12px;
}
input:hover { border-color: var(--dh-border-strong); }
input.code {
  font-family: var(--dh-mono);
  text-transform: uppercase;
  letter-spacing: 0.12em;
  text-align: center;
  font-size: 16px;
}
button {
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 40px;
  padding: 0 11px;
  margin: 0 0 10px;
  border-radius: 8px;
  border: 1px solid var(--dh-border);
  background: var(--dh-bg);
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
}
.btn:hover { background: var(--dh-hover); }
.btn.primary {
  background: var(--dh-primary);
  border-color: var(--dh-primary);
  color: var(--dh-primary-fg);
}
.btn.primary:hover { opacity: 0.88; }
.btn[disabled] { opacity: 0.45; cursor: not-allowed; }
.link {
  border: 0;
  background: none;
  padding: 0;
  color: var(--dh-text-2);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.link:hover { color: var(--dh-text); }
:focus-visible {
  outline: 2px solid var(--dh-link);
  outline-offset: 2px;
}
input:focus-visible { outline-offset: 0; border-color: var(--dh-link); }
.shown-code {
  font-family: var(--dh-mono);
  font-size: 30px;
  font-weight: 500;
  letter-spacing: 0.14em;
  padding: 18px 12px;
  margin: 0 0 16px;
  border: 1px solid var(--dh-border);
  border-radius: 8px;
  background: var(--dh-subtle);
  color: var(--dh-text);
  overflow-wrap: anywhere;
}
.error {
  color: var(--dh-bad);
  margin: 0 0 12px;
  text-align: left;
}
.error:empty { display: none; }
small {
  display: block;
  margin-top: 22px;
  color: var(--dh-text-3);
  font-size: 12px;
  line-height: 1.6;
}
small strong { color: var(--dh-text-2); font-weight: 500; }
`;

/** Everything the page does, once it is loaded. */
const script = `
"use strict";
const byId = (id) => document.getElementById(id);
const screens = ["loading", "enter", "signin", "signup", "confirm", "done", "problem"];

const show = (id) => {
  for (const screen of screens) byId(screen).hidden = screen !== id;
  const heading = byId(id).querySelector("h1");
  if (heading) heading.focus();
  const field = byId(id).querySelector("input");
  if (field) field.focus();
};

// The plugin accepts a code with or without its dash, in either case.
const normalize = (text) => text.replace(/[^a-z0-9]/gi, "").toUpperCase();
const pretty = (code) => code.length === 8 ? code.slice(0, 4) + "-" + code.slice(4) : code;
let code = normalize(new URLSearchParams(location.search).get("user_code") || "");

/** One call to the sign-in system. Rejects only when nothing answered. */
const call = async (path, body) => {
  const init = body === undefined
    ? { credentials: "same-origin" }
    : {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      };
  const response = await fetch("/api/auth" + path, init);
  let json = null;
  try { json = await response.json(); } catch {}
  return { ok: response.ok, status: response.status, body: json };
};

const problem = (title, text) => {
  byId("problem-title").textContent = title;
  byId("problem-text").textContent = text;
  show("problem");
};
const unreachable = () =>
  problem("Durablehooks could not be reached", "Check your connection, then reload this page.");
const again = "Run dh login again in your terminal for a new code.";

/** What went wrong with a code, in words. */
const codeProblem = (result) => {
  const error = result.body && result.body.error;
  if (result.status === 429) return problem("Too many tries for this code", again);
  if (error === "expired_token") return problem("This code has expired", "A code lasts 10 minutes. " + again);
  if (result.body && typeof result.body.error_description === "string" &&
      /already processed/i.test(result.body.error_description)) {
    return problem("This code has already been used", again);
  }
  return problem("This code is not valid", "Check it against the code in your terminal. " + again);
};

/** Signed in: claims the code for this account, once, and asks. */
const review = async (email) => {
  let result;
  try { result = await call("/device?user_code=" + encodeURIComponent(code)); }
  catch { return unreachable(); }
  if (!result.ok) return codeProblem(result);
  if (result.body.status !== "pending") return problem("This code has already been used", again);
  // The client is named only to the account the code was claimed for.
  if (!result.body.client_id) {
    return problem("Another account is approving this code", "Someone else opened it while signed in. " + again);
  }
  byId("shown-code").textContent = pretty(code);
  byId("account").textContent = email;
  show("confirm");
};

const start = async () => {
  if (code === "") return show("enter");
  let session;
  try { session = await call("/get-session"); } catch { return unreachable(); }
  if (session.ok && session.body && session.body.user) return review(session.body.user.email);
  show("signin");
};

const refusal = (result, fallback) =>
  result.body && typeof result.body.message === "string" && result.body.message !== ""
    ? result.body.message
    : fallback;

/** Sends a form's fields to an endpoint and reviews the code when it works. */
const submit = (formId, errorId, path, fields, fallback) => {
  const form = byId(formId);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = byId(errorId);
    error.textContent = "";
    const body = {};
    for (const field of fields) body[field] = form.elements[field].value;
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    let result;
    try { result = await call(path, body); }
    catch { button.disabled = false; return unreachable(); }
    button.disabled = false;
    if (!result.ok || !result.body || !result.body.user) {
      error.textContent = refusal(result, fallback);
      return;
    }
    form.elements.password.value = "";
    review(result.body.user.email);
  });
};

submit("signin-form", "signin-error", "/sign-in/email", ["email", "password"],
  "That email and password did not work.");
submit("signup-form", "signup-error", "/sign-up/email", ["name", "email", "password"],
  "The account could not be created.");

byId("enter-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const entered = normalize(byId("enter-code").value);
  if (entered === "") return;
  code = entered;
  history.replaceState(null, "", "?user_code=" + encodeURIComponent(code));
  start();
});

byId("restart").addEventListener("click", () => {
  code = "";
  history.replaceState(null, "", location.pathname);
  byId("enter-code").value = "";
  show("enter");
});

byId("to-signup").addEventListener("click", () => show("signup"));
byId("to-signin").addEventListener("click", () => show("signin"));

/** Approves or denies the code, then says so. */
const decide = async (path, title) => {
  const buttons = [byId("approve"), byId("deny")];
  for (const button of buttons) button.disabled = true;
  let result;
  try { result = await call(path, { userCode: code }); }
  catch { for (const button of buttons) button.disabled = false; return unreachable(); }
  if (!result.ok) return codeProblem(result);
  byId("done-title").textContent = title;
  show("done");
};
byId("approve").addEventListener("click", () => decide("/device/approve", "The CLI is signed in"));
byId("deny").addEventListener("click", () => decide("/device/deny", "The CLI was not signed in"));

byId("sign-out").addEventListener("click", async () => {
  try { await call("/sign-out", {}); } catch { return unreachable(); }
  show("signin");
});

start();
`;

/** The mark from the mockup, inline so nothing is fetched. */
const mark = `<div class="mark" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 3.2v6.3a3 3 0 0 0 6 0V8.2" /><circle cx="6" cy="3.2" r="0.6" fill="currentColor" /></svg></div>`;

const signInBody = `
<section id="loading">
  <h1 tabindex="-1">Authorize the Durablehooks CLI</h1>
  <p>Checking your code…</p>
</section>

<section id="enter" hidden>
  <h1 tabindex="-1">Authorize the Durablehooks CLI</h1>
  <p>Enter the code your terminal shows.</p>
  <form id="enter-form" method="post">
    <label for="enter-code">Code</label>
    <input id="enter-code" name="code" class="code" required autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="ABCD-EFGH" />
    <button class="btn primary" type="submit">Continue</button>
  </form>
</section>

<section id="signin" hidden>
  <h1 tabindex="-1">Sign in to Durablehooks</h1>
  <p>to authorize the CLI.</p>
  <form id="signin-form" method="post">
    <label for="signin-email">Email</label>
    <input id="signin-email" name="email" type="email" required autocomplete="username" />
    <label for="signin-password">Password</label>
    <input id="signin-password" name="password" type="password" required autocomplete="current-password" />
    <p id="signin-error" class="error" role="alert"></p>
    <button class="btn primary" type="submit">Sign in</button>
  </form>
  <small>No account yet? <button id="to-signup" class="link" type="button">Create an account</button></small>
</section>

<section id="signup" hidden>
  <h1 tabindex="-1">Create an account</h1>
  <p>Sign-up is open only to invited addresses.</p>
  <form id="signup-form" method="post">
    <label for="signup-name">Name</label>
    <input id="signup-name" name="name" required autocomplete="name" />
    <label for="signup-email">Email</label>
    <input id="signup-email" name="email" type="email" required autocomplete="email" />
    <label for="signup-password">Password</label>
    <input id="signup-password" name="password" type="password" required minlength="8" autocomplete="new-password" />
    <p id="signup-error" class="error" role="alert"></p>
    <button class="btn primary" type="submit">Create account</button>
  </form>
  <small>Have an account? <button id="to-signin" class="link" type="button">Sign in</button></small>
</section>

<section id="confirm" hidden>
  <h1 tabindex="-1">Authorize the Durablehooks CLI?</h1>
  <p>Check that this is the code in your terminal.</p>
  <div id="shown-code" class="shown-code"></div>
  <button id="approve" class="btn primary" type="button">Approve</button>
  <button id="deny" class="btn" type="button">Deny</button>
  <small>Signed in as <strong id="account"></strong>.<br />Not you? <button id="sign-out" class="link" type="button">Sign out</button></small>
</section>

<section id="done" hidden>
  <h1 id="done-title" tabindex="-1"></h1>
  <p>You can close this tab and go back to your terminal.</p>
</section>

<section id="problem" role="alert" hidden>
  <h1 id="problem-title" tabindex="-1"></h1>
  <p id="problem-text"></p>
  <small><button id="restart" class="link" type="button">Enter a different code</button></small>
</section>
`;

const signInOffBody = `
<section>
  <h1>There is nothing to sign in to</h1>
  <p>Sign-in is off on this stack, so the CLI works without it. Run dh commands as they are.</p>
</section>
`;

/**
 * The whole document. With sign-in off there is no account to sign in to,
 * so it says so and carries no script.
 */
export const document = (options: {
  readonly nonce: string;
  readonly signIn: boolean;
}): string =>
  [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<meta name="referrer" content="no-referrer" />',
    "<title>Authorize the Durablehooks CLI</title>",
    `<style nonce="${options.nonce}">${style}</style>`,
    "</head>",
    "<body>",
    "<main>",
    mark,
    options.signIn ? signInBody : signInOffBody,
    "</main>",
    options.signIn ? `<script nonce="${options.nonce}">${script}</script>` : "",
    "</body>",
    "</html>",
  ].join("\n");

/** The policy for one response: only its own style and script run. */
export const contentSecurityPolicy = (nonce: string): string =>
  [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ");

/** The page, with a fresh nonce and the headers that keep it to itself. */
export const response = Effect.fn("DevicePage.response")(function* (options: {
  readonly signIn: boolean;
}) {
  const random = yield* SecureRandom.SecureRandom;
  const bytes = yield* random.randomBytes(16);
  const nonce = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return HttpServerResponse.text(document({ nonce, signIn: options.signIn }), {
    contentType: "text/html; charset=utf-8",
    headers: {
      "content-security-policy": contentSecurityPolicy(nonce),
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
});
