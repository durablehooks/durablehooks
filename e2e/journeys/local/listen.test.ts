/**
 * A developer connects their machine to an environment with `dh listen`,
 * and the webhooks routed `via: "listen"` reach their app through it.
 *
 * The documented promises (docs/relay.md, sections 1 to 3, 5 and 7):
 * - `dh listen --local` means against the local stack what it means against
 *   a hosted one. It says on stderr which environment and API it is
 *   listening to, and as which machine; stdout is kept for results.
 * - `dh listener --json` prints the API's encoding of who is listening: the
 *   machine's name, the principal that connected, and whether it is online.
 * - Ctrl-C closes the socket cleanly and exits 0; the environment then has
 *   nobody listening.
 * - With nothing in the routing for it, it says so, and listens anyway.
 * - A destination with `via: "listen"` is sent by the machine running
 *   `dh listen`, to its URL from there: the webhook arrives at the app, and
 *   `dh deliveries` shows it delivered, and `dh tail` shows it settle.
 *   Stdout has one line per delivery once it is settled; with `--json`, the
 *   outcome it reported, and nothing else.
 * - One posted while `dh listen` was stopped waits, and arrives when it
 *   starts.
 * - `dh listen` sends only to its own machine unless told `--allow-host`;
 *   anything else fails as unreachable, saying the host and the flag.
 * - A delivery that failed is not retried: stderr says so, with the replay
 *   for this environment and stack, which delivers it once the cause is
 *   fixed. One that succeeded says nothing more.
 * - Every command it suggests names the environment and the API it
 *   resolved to, even when that was only `dh use local`: a bare `dh listen`
 *   says `--local`. A destination's query is sent, and never printed, on
 *   either stream or with `--json`.
 *
 * And what it says of signatures (docs/signatures.md, "Developing against
 * it locally"): once listening, each destination it sends to with the
 * command that reveals its signing secret there, never the secret, on
 * stdout or stderr, unless asked with `--show-secrets`, and what a
 * verified source's deliveries carry; each delivery's line ends with
 * whether its webhook was verified. What arrives at the app passes
 * Stripe's check with the Stripe secret the app has, and a Standard
 * Webhooks check with that signing secret (`e2e/acme/Providers.ts`).
 */
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import { Effect, Schema } from "effect";
import { verifyStandardWebhooks, verifyStripe } from "../../acme/Providers.ts";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Ports from "../../support/Ports.ts";
import * as Names from "../../support/Names.ts";

/** `dh deliveries get --json`: a delivery and its attempts. */
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({
    status: Schema.String,
    via: Schema.String,
    responseStatus: Schema.NullOr(Schema.Number),
  }),
  attempts: Schema.Array(
    Schema.Struct({
      url: Schema.NullOr(Schema.String),
      outcome: Schema.Struct({
        _tag: Schema.String,
        reason: Schema.optionalKey(Schema.String),
      }),
    }),
  ),
});

/** One line of `dh listen --json`: the outcome it reported. */
const Reported = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.Literal("Outcome"),
    deliveryId: Schema.String,
    durationMillis: Schema.Number,
    outcome: Schema.Union([
      Schema.Struct({
        _tag: Schema.Literal("Responded"),
        status: Schema.Number,
      }),
      Schema.Struct({
        _tag: Schema.Literal("Unreachable"),
        reason: Schema.String,
      }),
    ]),
  }),
);

const Presence = Schema.Struct({
  listening: Schema.NullOr(
    Schema.Struct({
      listener: Schema.String,
      machine: Schema.String,
      principal: Schema.Struct({ _tag: Schema.String }),
      connectedAt: Schema.String,
      heardAt: Schema.String,
      online: Schema.Boolean,
    }),
  ),
});

const stripeSecret = "whsec_listen_journey_stripe_4e1a";
const body = '{"id":"evt_listen","type":"payment_intent.succeeded"}';

/** A suggested `dh ...` command as the harness runs it: its words, after dh. */
const pasted = (command: string): ReadonlyArray<string> => {
  const [dh, ...words] = command.split(" ");
  expect(dh).toBe("dh");
  return words;
};

/** Text as a regular expression that matches only itself. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

journey(
  "dh listen connects the machine, sends what routing gives it (one waiting from before, a verified one with signatures the app's checks accept), refuses a host off the machine until --allow-host, and leaves nobody listening once it stops",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({
      local: open,
      environment,
      env: { STRIPE_WEBHOOK_SECRET: stripeSecret },
    });
    const machine = `box-${yield* Names.word(6)}`;
    const post = (source: string, json: unknown) =>
      Effect.flatMap(
        acme.emit({
          to: `${open.ingestUrl}/in/${environment}/${source}`,
          json,
        }),
        Accepted.of,
      );
    const delivery = (id: string) =>
      dh.json(DeliveryDetail, "deliveries", "get", id);
    const settled = (id: string, status: string) =>
      eventually(
        Effect.flatMap(delivery(id), (detail) =>
          holds(status, detail, (d) => d.delivery.status === status),
        ),
        { what: `the delivery to be ${status}`, within: "10 seconds" },
      );

    // 1. Nothing routed to it yet: it listens, says so, is seen online, and
    // nobody is listening once it stops.
    expect((yield* dh.json(Presence, "listener")).listening).toBeNull();
    const first = yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* dh.start("listen", "--local", "--name", machine);
        const [said] = yield* process.line(/^Listening to .*$/, "30 seconds");
        expect(said).toBe(
          `Listening to ${environment} at ${open.apiUrl} as ${machine}. Ctrl-C to stop.`,
        );
        // The hint is read after it connects, so it never delays that.
        yield* process.line(
          /^Warning: no destination has via: "listen"; nothing will be sent here\. /,
          "30 seconds",
        );
        expect((yield* dh.json(Presence, "listener")).listening).toMatchObject({
          machine,
          principal: { _tag: "Anyone" },
          online: true,
        });
        expect(yield* process.outputOf("stdout")).toBe("");
        return process;
        // Leaving the scope sends SIGINT, as Ctrl-C does.
      }),
    );
    expect(yield* first.exited).toBe(0);
    expect(yield* first.outputOf("stderr")).toContain("Stopped listening.");
    yield* eventually(
      Effect.flatMap(dh.json(Presence, "listener"), (shown) =>
        holds("nobody listening", shown, (value) => value.listening === null),
      ),
      { what: "the listener went away", within: "10 seconds" },
    );
    expect((yield* dh.run("listener")).stdout).toContain(
      "No machine is listening.",
    );

    // 2. Routing that sends through the machine: its app, a verified
    // Stripe source among what goes there, and a destination that is not
    // this machine (0.0.0.0 reaches Acme here, but is not a loopback name).
    const app = yield* Names.receiver("app");
    // A token in the query, as some handlers take one: sent, never printed.
    const appQuery = "sample=synthetic_131";
    const appUrl = `${acme.hook(app)}?${appQuery}`;
    const appShown = `${acme.hook(app)}?…`;
    const marker = "synthetic_tail_131";
    const offlineUrl = `http://127.0.0.1:${yield* Ports.free}/hook?label=left)${marker}`;
    const offline = Effect.fnUntraced(function* () {
      const [id = ""] = (yield* post("offline", { n: 1 })).deliveries;
      const [attempt] = (yield* settled(id, "failed")).attempts;
      expect(attempt?.url).toBe(offlineUrl);
      expect(attempt?.outcome._tag).toBe("Unreachable");
      expect(attempt?.outcome.reason).toBeTruthy();
      expect(attempt?.outcome.reason).not.toContain(marker);
      return id;
    });
    const elsewhere = yield* Names.receiver("elsewhere");
    const elsewhereUrl = `http://0.0.0.0:${new URL(acme.url).port}/hooks/${elsewhere}`;
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        sources: { stripe: { verify: "stripe" } },
        destinations: {
          offline: { url: offlineUrl, via: "listen" },
          app: { url: appUrl, via: "listen" },
          elsewhere: { url: elsewhereUrl, via: "listen" },
        },
        connections: [
          { source: "stripe", destination: "app" },
          { source: "orders", destination: "app" },
          { source: "offline", destination: "offline" },
          { source: "remote", destination: "elsewhere" },
        ],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    expect(
      (yield* dh.run(
        "secrets",
        "set",
        "stripe",
        "--from-env",
        "STRIPE_WEBHOOK_SECRET",
      )).code,
    ).toBe(0);
    const event = yield* dh.write("event.json", body);

    // Posted while nobody listens: stored, and it waits.
    const waiting = yield* post("orders", { sent: "while away" });
    const [waitingId = ""] = waiting.deliveries;
    expect((yield* delivery(waitingId)).delivery.status).toBe("pending");
    expect((yield* acme.received(app, { wait: 0 })).requests).toHaveLength(0);

    // `dh tail` watches, in another terminal.
    const tail = yield* dh.start("tail");
    yield* tail.line(/^Watching .+ Ctrl-C to stop\.$/, "15 seconds");

    // 3. Listening again, told only by `dh use local` where: it says what
    // it signs with, sends what waited, sends a verified webhook signed as
    // Stripe's and ours, and refuses the destination that is not this
    // machine.
    const reason =
      "Not sent: 0.0.0.0 is not this machine. Restart dh listen with --allow-host 0.0.0.0 to allow it.";
    const second = yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* dh.start("listen");
        // The local stack, as `dh use local` chose it.
        yield* process.line(
          new RegExp(
            `^Listening to ${environment} at ${literal(open.apiUrl)} as .+\\. Ctrl-C to stop\\.$`,
          ),
          "30 seconds",
        );
        yield* process.line(
          /^ +stripe: deliveries carry a fresh Stripe-Signature for your Stripe secret$/,
          "15 seconds",
        );
        // App's block: its name, then the command that reveals its signing
        // secret here, which is pasted as it is to read it.
        const said = (yield* process.outputOf("stderr")).split("\n");
        const appLine = said.findIndex((line) => /^ {2}app {2}/.test(line));
        expect(appLine).toBeGreaterThanOrEqual(0);
        const [, reveal = ""] =
          /^ +Signing secret: hidden\. Reveal: (dh secrets reveal --destination app -e \S+ --local)\s{3}\(webhook-signature, Standard Webhooks\)$/.exec(
            said[appLine + 1] ?? "",
          ) ?? [];
        expect(reveal).toBe(
          `dh secrets reveal --destination app -e ${environment} --local`,
        );
        const revealed = yield* dh.run(...pasted(reveal));
        expect(revealed.code).toBe(0);
        const printed = revealed.stdout.trim();
        expect(printed).toStartWith("whsec_");

        // What waited arrives, once, as it was sent.
        const arrived = yield* acme.received(app, { wait: 1, timeout: 30_000 });
        expect(arrived.requests).toHaveLength(1);
        const [request] = arrived.requests;
        expect(request?.method).toBe("POST");
        expect(request?.headers["x-durablehooks-delivery-id"]).toBe(waitingId);
        expect(request?.query).toBe(appQuery);
        expect(
          JSON.parse(Buffer.from(request!.bodyBase64, "base64").toString()),
        ).toEqual({ sent: "while away" });
        yield* process.line(
          new RegExp(
            `^${waitingId}  delivered +\\d+ms  ${literal(appShown)}  200  `,
          ),
          "30 seconds",
        );
        const shown = yield* settled(waitingId, "delivered");
        expect(shown.delivery).toMatchObject({
          via: "listen",
          responseStatus: 200,
        });
        expect(shown.attempts).toHaveLength(1);
        // And `dh tail` saw it settle.
        yield* tail.line(
          new RegExp(
            `<--  ${waitingId}  delivered  200  app \\(.+\\)  for ${waiting.id}$`,
          ),
          "30 seconds",
        );

        // Signed by "Stripe" two minutes ago, sent through ingest: it
        // arrives with a Stripe signature made fresh, which Stripe's check
        // accepts with the app's secret, and ours, with the printed one.
        const signedAt = Math.floor(Date.now() / 1000) - 120;
        const v1 = createHmac("sha256", stripeSecret)
          .update(`${signedAt}.${body}`)
          .digest("hex");
        const sent = yield* dh.run(
          "send",
          "stripe",
          "-d",
          `@${event}`,
          "-H",
          `stripe-signature: t=${signedAt},v1=${v1}`,
        );
        expect(sent.code).toBe(0);
        const both = yield* acme.received(app, { wait: 2, timeout: 30_000 });
        const signed = both.requests[1];
        const delivered = new Uint8Array(
          Buffer.from(signed?.bodyBase64 ?? "", "base64"),
        );
        const headers = signed?.headers ?? {};
        const now = Math.floor(Date.now() / 1000);
        expect(
          verifyStripe(
            headers["stripe-signature"],
            delivered,
            stripeSecret,
            now,
          ),
        ).toBe("ok");
        expect(headers["stripe-signature"]).not.toContain(`t=${signedAt},`);
        expect(verifyStandardWebhooks(headers, delivered, printed, now)).toBe(
          "ok",
        );
        expect(headers["x-durablehooks-verified"]).toBe("true");
        const signedId = headers["x-durablehooks-delivery-id"] ?? "";
        expect(signedId).not.toBe("");
        yield* process.line(
          new RegExp(
            `^${literal(signedId)}  delivered +\\d+ms  ${literal(appShown)}  200  .*  verified$`,
          ),
          "30 seconds",
        );

        // Not this machine: refused, saying why and what to do.
        const refused = yield* post("remote", { n: 1 });
        const [refusedId = ""] = refused.deliveries;
        const [line] = yield* process.line(
          new RegExp(`^${refusedId} .*$`),
          "30 seconds",
        );
        expect(line).toBe(
          `${refusedId}  failed         0ms  ${elsewhereUrl}  unreachable: ${reason}`,
        );
        expect((yield* settled(refusedId, "failed")).attempts).toEqual([
          { url: elsewhereUrl, outcome: { _tag: "Unreachable", reason } },
        ]);
        // Nothing retries it: stderr says so, with the replay for here.
        const [, replay = ""] = yield* process.line(
          /^No automatic retry through dh listen\. Once fixed: (.+)$/,
          "15 seconds",
        );
        expect(replay).toBe(
          `dh deliveries replay ${refusedId} -e ${environment} --local`,
        );
        const id = yield* offline();
        yield* process.line(new RegExp(`^${id} .*unreachable:`), "15 seconds");
        yield* process.line(
          new RegExp(`^No automatic retry.*${id} `),
          "15 seconds",
        );
        return { process, replay, refusedId, secret: printed };
      }),
    );
    expect(yield* second.process.exited).toBe(0);
    // The secret was never printed, and only the failure has a next step.
    const secondSaid =
      (yield* second.process.outputOf("stdout")) +
      (yield* second.process.outputOf("stderr"));
    expect(secondSaid).not.toContain(second.secret);
    expect(secondSaid).not.toContain(appQuery);
    expect(secondSaid).not.toContain(marker);
    expect(secondSaid.match(/No automatic retry/g)).toHaveLength(2);
    expect(
      (yield* acme.received(elsewhere, { wait: 0 })).requests,
    ).toHaveLength(0);

    // 4. Allowed with --allow-host, and with --json: it arrives, and stdout
    // is the outcome alone, one JSON document per delivery. The replay
    // suggested for the refused one, pasted, now delivers it.
    const third = yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* dh.start(
          "listen",
          "--local",
          "--allow-host",
          "0.0.0.0",
          "--json",
        );
        yield* process.line(/^Listening to /, "30 seconds");
        const allowed = yield* post("remote", { n: 2 });
        const [allowedId = ""] = allowed.deliveries;
        const arrived = yield* acme.received(elsewhere, {
          wait: 1,
          timeout: 30_000,
        });
        expect(arrived.requests[0]?.headers["x-durablehooks-delivery-id"]).toBe(
          allowedId,
        );
        const [json] = yield* process.line(/^\{.*$/, "30 seconds");
        expect(yield* Schema.decodeUnknownEffect(Reported)(json)).toMatchObject(
          {
            deliveryId: allowedId,
            outcome: { _tag: "Responded", status: 200 },
          },
        );
        yield* settled(allowedId, "delivered");

        const replayed = yield* dh.run(...pasted(second.replay));
        expect(replayed.code).toBe(0);
        const again = yield* acme.received(elsewhere, {
          wait: 2,
          timeout: 30_000,
        });
        expect(again.requests[1]?.headers["x-durablehooks-delivery-id"]).toBe(
          second.refusedId,
        );
        const shown = yield* settled(second.refusedId, "delivered");
        expect(shown.attempts.map((each) => each.outcome._tag)).toEqual([
          "Unreachable",
          "Responded",
        ]);
        const id = yield* offline();
        yield* process.line(
          new RegExp(`^\\{.*${id}.*Unreachable`),
          "15 seconds",
        );
        return process;
      }),
    );
    expect(yield* third.exited).toBe(0);
    const outcomes = (yield* third.outputOf("stdout")).trim().split("\n");
    expect(outcomes).toHaveLength(3);
    for (const each of outcomes)
      yield* Schema.decodeUnknownEffect(Reported)(each);
    expect(yield* third.outputOf("stderr")).not.toContain(second.secret);
    for (const stream of ["stdout", "stderr"] as const)
      expect(yield* third.outputOf(stream)).not.toMatch(
        /sample=synthetic_131|synthetic_tail_131/,
      );

    // 5. Asked with --show-secrets, the signing secret is printed whole, on
    // stderr: the one reveal prints.
    yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* dh.start("listen", "--local", "--show-secrets");
        const [, shown = ""] = yield* process.line(
          /^ +Signing secret: (whsec_\S+)\s{3}\(webhook-signature, Standard Webhooks\)$/,
          "30 seconds",
        );
        expect(shown).toBe(second.secret);
        expect(yield* process.outputOf("stdout")).toBe("");
        // The key alone: the destination's query is still not printed.
        expect(yield* process.outputOf("stderr")).not.toContain(appQuery);
      }),
    );
  }),
  { timeout: 120_000 },
);
