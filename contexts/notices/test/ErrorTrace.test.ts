/**
 * What counts as an error in another Worker's invocation, and what of it
 * is kept: the filter (an outcome, an exception, a 5xx, a line logged at
 * error level by `console.error` or by Effect's logger; never a client
 * that went away, a 4xx or a warning), and the cleaning, against messages
 * built to leak: credentials of every shape, URLs with paths and queries,
 * paths with tokens in them, styling, many lines, and great length.
 */
import { describe, expect, test } from "bun:test";
import {
  clean,
  ErrorSample,
  errorLogOf,
  errorOf,
  type Invocation,
  maskSecrets,
  messageLength,
  pathLength,
  requestWhere,
  type TraceLine,
  type Trigger,
  whereOf,
} from "../src/domain/ErrorTrace.ts";

const fetchOf = (
  status: number | null,
  url = "https://api.durablehooks.com/v1/workspaces?limit=10",
  method = "GET",
): Trigger => ({ _tag: "Fetch", method, url, status });

const invocation = (overrides: Partial<Invocation> = {}): Invocation => ({
  scriptName: "api",
  outcome: "ok",
  trigger: fetchOf(200),
  exceptions: [],
  logs: [],
  ...overrides,
});

const named = (scriptName: string | null) => scriptName ?? "a Worker";

/** A line as Effect's logger writes it in workerd: through `console.log`. */
const effectLine = (level: string, message: string): TraceLine => ({
  level: "log",
  message: [`[10:12:03.381] ${level} (#170): ${message}`],
});

/** The same, as its browser form writes it, with its styling. */
const styledLine = (level: string, message: string): TraceLine => ({
  level: "log",
  message: [
    `%c[10:12:03.381] %c${level}%c (#170): %c${message}`,
    "color:gray",
    "color:red",
    "",
    "color:deepskyblue",
  ],
});

describe("the filter", () => {
  test("an invocation that went well is not an error, whatever it logged below error", () => {
    expect(errorOf(invocation(), named)).toBeNull();
    expect(
      errorOf(
        invocation({
          logs: [
            effectLine("INFO", "the hourly checks ran"),
            effectLine("WARN", "a notice could not be put on the queue"),
            { level: "warn", message: ["something to look at"] },
            { level: "log", message: ["ERROR in a word, not a level"] },
          ],
        }),
        named,
      ),
    ).toBeNull();
  });

  test("a 4xx is the caller's, and a client that went away is the client's", () => {
    for (const status of [400, 401, 403, 404, 409, 429, 499]) {
      expect(
        errorOf(invocation({ trigger: fetchOf(status) }), named),
      ).toBeNull();
    }
    for (const outcome of ["canceled", "responseStreamDisconnected"]) {
      expect(errorOf(invocation({ outcome }), named)).toBeNull();
    }
  });

  test("a 5xx is an error, 503 included, named by its status", () => {
    for (const status of [500, 502, 503, 504]) {
      expect(errorOf(invocation({ trigger: fetchOf(status) }), named)).toEqual(
        new ErrorSample({
          worker: "api",
          kind: `HTTP ${status}`,
          where: "GET /v1/workspaces",
          message: null,
        }),
      );
    }
  });

  test("an outcome other than ok is an error, named by the outcome", () => {
    for (const outcome of [
      "exception",
      "exceededCpu",
      "exceededMemory",
      "scriptNotFound",
      "unknown",
    ]) {
      expect(errorOf(invocation({ outcome }), named)?.kind).toBe(outcome);
    }
  });

  test("an exception is an error, and its name and first line are the message", () => {
    const error = errorOf(
      invocation({
        outcome: "exception",
        trigger: { _tag: "Rpc", method: "claimDelivery" },
        exceptions: [
          {
            name: "TypeError",
            message:
              "Cannot read properties of undefined (reading 'id')\n    at handler (worker.js:10:3)",
          },
        ],
      }),
      named,
    );
    expect(error).toEqual(
      new ErrorSample({
        worker: "api",
        kind: "exception",
        where: "call claimDelivery",
        message:
          "TypeError: Cannot read properties of undefined (reading 'id')",
      }),
    );
  });

  test("an exception caught by the runtime with the outcome ok is still an error", () => {
    expect(
      errorOf(
        invocation({ exceptions: [{ name: "Error", message: "boom" }] }),
        named,
      ),
    ).toEqual(
      new ErrorSample({
        worker: "api",
        kind: "exception",
        where: "GET /v1/workspaces",
        message: "Error: boom",
      }),
    );
  });

  test("an error logged by Effect's logger is an error, with the cause on the next line", () => {
    const error = errorOf(
      invocation({
        trigger: fetchOf(503),
        logs: [
          effectLine("INFO", "started"),
          effectLine("ERROR", "a store was unavailable"),
          { level: "log", message: [] },
          {
            level: "log",
            message: [
              "PersistenceError: D1_ERROR: network connection lost\n    at x",
            ],
          },
          { level: "log", message: ["durablehooks.environment.id:", "env_1"] },
        ],
      }),
      named,
    );
    expect(error).toEqual(
      new ErrorSample({
        worker: "api",
        kind: "HTTP 503",
        where: "GET /v1/workspaces",
        message:
          "a store was unavailable: PersistenceError: D1_ERROR: network connection lost",
      }),
    );
  });

  test("an error logged with no 5xx and nothing else is an error of its own kind", () => {
    const error = errorOf(
      invocation({
        trigger: { _tag: "Queue", queue: "durablehooks-dispatch" },
        logs: [effectLine("ERROR", "dispatch will be retried")],
      }),
      named,
    );
    expect(error?.kind).toBe("error logged");
    expect(error?.where).toBe("queue durablehooks-dispatch");
    expect(error?.message).toBe("dispatch will be retried");
  });

  test("a trace with no script name is named as the caller says", () => {
    expect(
      errorOf(invocation({ scriptName: null, trigger: fetchOf(500) }), named)
        ?.worker,
    ).toBe("a Worker");
  });
});

describe("error-level lines", () => {
  test("console.error is an error, its first line the message", () => {
    expect(
      errorLogOf([
        { level: "error", message: ["Better Auth: database error\nstack"] },
      ]),
    ).toBe("Better Auth: database error");
  });

  test("an error passed to console.error is read by its name and message", () => {
    expect(
      errorLogOf([
        {
          level: "error",
          message: [{ name: "RangeError", message: "too far" }],
        },
      ]),
    ).toBe("RangeError: too far");
  });

  test("Effect's browser form, with its styling, is read as its plain form is", () => {
    expect(errorLogOf([styledLine("ERROR", "could not report usage")])).toBe(
      "could not report usage",
    );
    expect(errorLogOf([styledLine("WARN", "only a warning")])).toBeNull();
  });

  test("FATAL counts, and log spans before the message are passed over", () => {
    expect(
      errorLogOf([
        {
          level: "log",
          message: [
            "[10:12:03.381] FATAL (#1) Dispatcher.dispatch=5ms: it all fell over",
          ],
        },
      ]),
    ).toBe("it all fell over");
  });

  test("an annotation after the line is not taken for its cause", () => {
    expect(
      errorLogOf([
        effectLine("ERROR", "relay: could not take a delivery"),
        { level: "log", message: ["durablehooks.delivery.id:", "del_1"] },
      ]),
    ).toBe("relay: could not take a delivery");
  });

  test("a line with no text, or none at error level, is nothing", () => {
    expect(errorLogOf([])).toBeNull();
    expect(errorLogOf([{ level: "error", message: [42] }])).toBeNull();
    expect(errorLogOf([{ level: "log", message: "plain" }])).toBeNull();
  });
});

describe("cleaning a message", () => {
  test("keeps only the first line that is not blank", () => {
    expect(clean("\n\n  first line  \nsecond line")).toBe("first line");
    expect(clean("   \n  ")).toBeNull();
  });

  test("reduces every URL to its host, its path, query and credentials gone", () => {
    expect(
      clean(
        "fetch to https://user:pw@hooks.example.com:8443/secret/path?token=abc failed, then http://10.0.0.1/x",
      ),
    ).toBe("fetch to hooks.example.com failed, then 10.0.0.1");
    expect(
      clean("websocket wss://api.durablehooks.com/v1/relay?k=v closed"),
    ).toBe("websocket api.durablehooks.com closed");
  });

  test("removes a query after a path, and a bare query", () => {
    expect(clean("GET /v1/environments?cursor=abc&secret=x failed")).toBe(
      "GET /v1/environments failed",
    );
    expect(clean("refused ?code=123&state=456 here")).toBe("refused here");
  });

  test("masks an API key's secret wherever it is", () => {
    const secret = "dh_Q2hhbmdlIG1lIGlmIHlvdSBjYW4gcmVhZCB0aGlz";
    const cleaned = clean(`key ${secret} was refused; "${secret}"`) ?? "";
    expect(cleaned).not.toContain(secret.slice(3));
    expect(cleaned).toContain("dh_…");
  });

  test("masks bearer and basic credentials", () => {
    const cleaned =
      clean(
        "Authorization: Bearer abc.def.ghi and Basic dXNlcjpwYXNz were sent",
      ) ?? "";
    expect(cleaned).not.toContain("abc.def.ghi");
    expect(cleaned).not.toContain("dXNlcjpwYXNz");
  });

  test("masks a value given to a name that sounds like a secret", () => {
    for (const [text, leaked] of [
      ["token=hunter2", "hunter2"],
      ['password: "correct horse"', "correct"],
      ["api_key=K", "=K"],
      ["session_id=s3ss10n", "s3ss10n"],
      ["cookie=better-auth.session_token%3Dxyz", "xyz"],
      ['{"secret":"shh"}', "shh"],
    ] as const) {
      expect(clean(text) ?? "").not.toContain(leaked);
    }
  });

  test("masks a JWT, long hex and long base64, and keeps our identifiers", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVl";
    const hex =
      "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    const b64 = "QmV0dGVyQXV0aFNlc3Npb25Ub2tlbjEyMzQ1Njc4OTA";
    const cleaned = clean(
      `${jwt} ${hex} ${b64} env_01JDK3V8Q2Z5X7W9B4N6M0R1TC`,
    );
    expect(cleaned).not.toContain("eyJ");
    expect(cleaned).not.toContain(hex);
    expect(cleaned).not.toContain(b64);
    expect(cleaned).toContain("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
  });

  test("keeps long words and long numbers, which are not secrets", () => {
    expect(
      clean("internationalization-configuration failed 123456789012345678901"),
    ).toBe("internationalization-configuration failed 123456789012345678901");
  });

  test("masks a JSON object whole, nested ones too, and everything after it on its line, and keeps braces that are not JSON", () => {
    expect(
      clean('bad body {"user":{"email":"a@b.c","card":"4242"},"n":1} seen'),
    ).toBe("bad body {…}");
    expect(clean("PersistenceError { operation: list }")).toBe(
      "PersistenceError { operation: list }",
    );
  });

  test("masks a JSON object whose strings hold braces, or that was cut off inside one", () => {
    const masked = clean(
      'payload: {"email":"ada@example.com","note":"a } and { b","card":"4242"} seen',
    );
    expect(masked).toBe("payload: {…}");
    const cut = clean('payload: {"note":"x}","email":"ada@example.com');
    expect(cut).toBe("payload: {…}");
    const cutAfterBrace = clean('payload: {"note":"}ada@example.com');
    expect(cutAfterBrace).toBe("payload: {…}");
    const unclosed = clean('payload: {"email":"ada@example.com"');
    expect(unclosed).toBe("payload: {…}");
    for (const text of [masked, cut, cutAfterBrace, unclosed]) {
      expect(text).not.toContain("ada@example.com");
      expect(text).not.toContain("4242");
    }
  });

  test("removes styling and collapses spaces", () => {
    expect(clean("\u001b[31m%cred   text\u001b[0m")).toBe("red text");
  });

  test("cuts to the longest kept, with an ellipsis", () => {
    const cleaned = clean("word ".repeat(100)) ?? "";
    expect(cleaned.length).toBe(messageLength);
    expect(cleaned.endsWith("…")).toBe(true);
  });

  test("nothing of a webhook survives, whatever a careless log put in the message", () => {
    const leaky =
      'could not deliver to https://customer.example.com/hooks/abcdef?sig=0123456789abcdef0123456789abcdef with header x-signature: t=1,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd body {"card":"4242424242424242","email":"a@b.c"} after 3 tries';
    const cleaned = clean(leaky) ?? "";
    expect(cleaned).not.toContain("4242");
    expect(cleaned).not.toContain("a@b.c");
    expect(cleaned).not.toContain("/hooks/abcdef");
    expect(cleaned).not.toContain("sig=");
    expect(cleaned).not.toContain(
      "5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd",
    );
    expect(cleaned).toContain("customer.example.com");
    // The object goes with the rest of its line.
    expect(cleaned).toMatch(/ body \{…\}$/);
    expect(cleaned.length).toBeLessThanOrEqual(messageLength);
  });
});

describe("where it happened", () => {
  test("a request is its method and path, with no query or fragment", () => {
    expect(
      requestWhere(
        "POST",
        "https://in.durablehooks.com/in/k3v8q2p4m7x9/stripe?token=abc#frag",
      ),
    ).toBe("POST /in/k3v8q2p4m7x9/stripe");
  });

  test("a path segment shaped like a credential is masked; our identifiers stay", () => {
    expect(
      requestWhere(
        "GET",
        "https://api.durablehooks.com/api/auth/reset-password/Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA",
      ),
    ).toBe("GET /api/auth/reset-password/…");
    expect(
      requestWhere(
        "GET",
        "https://api.durablehooks.com/v1/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC/deliveries",
      ),
    ).toBe("GET /v1/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC/deliveries");
  });

  test("an address that is not a URL keeps no host, and a long path is cut", () => {
    expect(requestWhere("GET", "/relative/path?x=1")).toBe(
      "GET /relative/path",
    );
    expect(requestWhere("GET", "nonsense://")).toBe("GET");
    const long = requestWhere("GET", `https://a.test/${"segment/".repeat(40)}`);
    expect(long.length).toBe(pathLength);
  });

  test("every other trigger, in a few words", () => {
    expect(whereOf({ _tag: "Rpc", method: "recordAttempt" })).toBe(
      "call recordAttempt",
    );
    expect(whereOf({ _tag: "Scheduled", cron: "10 * * * *" })).toBe(
      "cron 10 * * * *",
    );
    expect(whereOf({ _tag: "Queue", queue: "notices" })).toBe("queue notices");
    expect(whereOf({ _tag: "Alarm" })).toBe("alarm");
    expect(whereOf({ _tag: "WebSocket", event: "message" })).toBe(
      "websocket message",
    );
    expect(whereOf({ _tag: "Other" })).toBeNull();
  });
});

describe("maskSecrets", () => {
  test("leaves ordinary text alone", () => {
    const text = "the canary could not be read: refused";
    expect(maskSecrets(text)).toBe(text);
  });
});
