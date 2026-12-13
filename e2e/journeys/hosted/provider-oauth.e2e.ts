/**
 * A browser talks to Acme as GitHub or Polar, through the real Workers and
 * Distilled. Only the mock provider knows the key obtained at registration.
 * Each provider must reject a changed body and deliver the original once.
 *
 * Signing in lands on the source's screen at `#test-event`: the test
 * event's form is open, nothing is sent by landing, and the screen waits
 * for the provider, as a test event never counts. Once the provider's
 * signed webhook arrives, its delivery leads, and the tampered one held
 * before it stays said in the head.
 */
import { expect } from "e2e";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Http from "../../support/Http.ts";
import {
  browserJourney,
  press,
  signInToDashboard,
} from "../../support/BrowserJourney.ts";
import { HostedStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();
for (const provider of ["github", "polar"] as const) {
  browserJourney(
    "OAuth • " +
      provider +
      " registers a webhook and verifies a delivery signed by the provider",
    (page) =>
      Effect.gen(function* () {
        const hosted = yield* HostedStack;
        const acme = yield* Acme;
        const { cli, email, environment, ingest } = yield* owner;
        const env = yield* environment("oauth-" + provider);
        const receiver = yield* Names.receiver(provider);
        yield* page.resize(provider === "polar" ? 390 : 1180, 840);
        const path = hosted.webUrl + "/app/env/" + env.id;
        const endpoint = ingest(env) + "/" + provider;
        const event = provider === "github" ? "push" : "subscription.active";
        const emit = (tamper: boolean) =>
          Http.send("POST", acme.url + "/oauth-fixture/emit", {
            json: { endpoint, event, tamper },
          });
        const dh = yield* cli({ environment: env });
        const link = yield* dh.run(
          "connect",
          provider,
          "--url",
          acme.hook(receiver),
          "--oauth",
          "--json",
          ...(provider === "github"
            ? ["--repo", "example/demo"]
            : ["--mode", "sandbox"]),
        );
        expect(link.code).toBe(0);
        const approval = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ url: Schema.String })),
        )(link.stdout);
        expect(
          approval.url.startsWith(hosted.webUrl + "/v1/connections/oauth/"),
        ).toBe(true);
        expect(approval.url).not.toContain(receiver);
        yield* page.navigate(approval.url);
        yield* page.says("Sign in to continue");
        yield* signInToDashboard(page, hosted.webUrl, {
          email,
          password: Owner.password,
        });
        yield* page.navigate(approval.url);
        yield* page.shows("#allow");
        yield* page.click(provider === "github" ? "#invalid" : "#deny");
        if (provider === "github") yield* page.says("Approval expired");
        else
          yield* page.says(
            "Authorization cancelled. No connection was created.",
          );
        expect((yield* emit(false)).status).toBe(404);
        expect((yield* dh.run("routing", "--json")).stdout).not.toContain(
          receiver,
        );

        if (provider === "polar") {
          yield* page.navigate(path + "/setup");
          yield* page.says("Connect your first webhook");
          yield* page.click(
            "[data-slot=provider-picker] a[data-provider=polar]",
          );
        } else {
          yield* page.navigate(path + "/connections");
          yield* page.shows("[data-slot=new-connection]");
          yield* press(page, "New connection");
          yield* page.click(
            "[data-slot=connect-dialog] button[data-provider=github]",
          );
        }
        yield* page.shows(
          provider === "github" ? "input[name=repo]" : "select[name=mode]",
        );
        yield* page.fill(
          "[data-slot=provider-form] input[name=url]",
          acme.hook(receiver),
        );
        if (provider === "github")
          yield* page.fill("input[name=repo]", "example/demo");
        expect(
          yield* page.evaluate(
            'document.querySelectorAll("[data-slot=provider-form] input[type=password]").length',
          ),
        ).toBe(0);
        // The button named for signing in is the one that leaves for the
        // provider: a person presses what it says, not the submit selector.
        yield* press(
          page,
          "Sign in with " + (provider === "github" ? "GitHub" : "Polar"),
        );
        yield* page.shows("#allow");
        expect(yield* page.text("h1")).toBe(
          provider === "github" ? "GitHub" : "Polar sandbox",
        );
        yield* page.click("#allow");
        yield* page.shows("[data-slot=send-test-event]", "20 seconds");
        expect(yield* page.address).toBe(
          new URL(path).pathname + "/sources/" + provider,
        );
        // Landed: waiting for the provider, the test event's form open
        // and nothing sent, and no word of test events, as none came.
        yield* page.shows("[data-slot=source-waiting]", "20 seconds");
        yield* page.says(
          "Waiting for " + (provider === "github" ? "GitHub" : "Polar"),
        );
        yield* page.shows("[data-slot=test-event-form]");
        expect(yield* page.visible("[data-slot=test-event-form]")).toBe(true);
        expect(yield* page.visible("[data-slot=test-result]")).toBe(false);
        expect(yield* page.visible("[data-slot=test-explanation]")).toBe(false);
        expect(yield* page.text("[data-slot=source-standing]")).toBe(
          "Awaiting verification",
        );
        const posted = (yield* page.requests).filter(
          (request) =>
            request.method === "POST" &&
            request.url.includes("/sources/" + provider + "/test"),
        );
        expect(posted).toEqual([]);
        expect((yield* emit(true)).status).toBe(401);
        const sent = yield* emit(false);
        expect(sent.status).toBe(200);
        const delivered = yield* acme.received(receiver, {
          wait: 1,
          timeout: 20000,
        });
        expect(delivered.count).toBe(1);
        const first = delivered.requests[0];
        expect(Buffer.from(first?.bodyBase64 ?? "", "base64").toString()).toBe(
          sent.text,
        );
        expect(first?.headers["x-durablehooks-verified"]).toBe("true");
        // The provider's own signed webhook is what verifies the setup,
        // and its response leads; the tampered one it sent first is
        // really held, so the head says so rather than Verified.
        yield* page.shows("[data-slot=source-delivery]", "30 seconds");
        yield* page.shows("[data-slot=source-failures]");
        expect(yield* page.text("[data-slot=source-standing]")).toBe("Held 1");
      }),
    { timeout: 120000 },
  );
}
