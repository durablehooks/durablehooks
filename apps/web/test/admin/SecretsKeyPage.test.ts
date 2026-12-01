/**
 * The Secrets key screen: the keys the service runs with, each by its
 * fingerprint, in each state the read can be in; and the walk that
 * re-encrypts every environment, page after page, with its totals, a page
 * that fails, and what an ended pass says an operator may do.
 */
import { describe, expect } from "bun:test";
import {
  OperatorKeyInUse,
  OperatorResealPage,
  OperatorSecretsKeys,
} from "@durablehooks/api/AdminApi";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Component } from "@effect/ui";
import { Effect } from "effect";
import { action } from "../../src/admin/domain/Actions.ts";
import {
  ReadKeysAgain,
  ResealSecrets,
  SecretsKeyPageMessage,
  SecretsKeyPageNoDeps,
} from "../../src/admin/pages/secrets-key/SecretsKeyPage.ts";
import { LogTag, SecretsKeyTag } from "../../src/admin/queries/tags.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import { environmentId } from "./fixtures.ts";

const other = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TD");
const third = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TE");

const rotating = (
  keys: ReadonlyArray<{ version: number; fingerprint: string | null }> = [
    { version: 1, fingerprint: "1111aaaa2222bbbb" },
    { version: 2, fingerprint: "3333cccc4444dddd" },
  ],
) =>
  new OperatorSecretsKeys({
    environments: 60,
    reading: {
      _tag: "Answered",
      environmentId,
      sealing: 2,
      keys: keys.map((key) => new OperatorKeyInUse(key)),
    },
  });

const page = (
  fields: Partial<ConstructorParameters<typeof OperatorResealPage>[0]> = {},
) =>
  new OperatorResealPage({
    asked: 25,
    resealed: 0,
    unreadable: [],
    notAsked: [],
    next: null,
    ...fields,
  });

describe("SecretsKeyPage: the keys in use", () => {
  it.effect(
    "shows each version, which one seals, and its fingerprint, and what to compare it with",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SecretsKeyPageNoDeps, {});
        s.loaded("keys", rotating());

        s.expect(Locator.attr("data-version", "1")).toHaveText(
          /Version 1.*Reads only.*1111aaaa2222bbbb/,
        );
        s.expect(Locator.attr("data-version", "2")).toHaveText(
          /Version 2.*Seals.*3333cccc4444dddd/,
        );
        s.expect(Locator.attr("data-slot", "keys")).toHaveText(
          /Compare it with the one bun run bootstrap:key prints for the offline copy: the same fingerprint is the same key\./,
        );
        s.expect(
          HtmlLocator.role("link", { name: environmentId }),
        ).toHaveAttribute("href", `/environments/${environmentId}`);
        s.expect(Locator.attr("data-slot", "unread-keys")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "reseal")).toHaveText(
          /under version 2/,
        );
      }),
  );

  it.effect("says plainly when a key could not be read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretsKeyPageNoDeps, {});
      s.loaded(
        "keys",
        rotating([
          { version: 1, fingerprint: null },
          { version: 2, fingerprint: "3333cccc4444dddd" },
        ]),
      );
      s.expect(Locator.attr("data-slot", "unread-key")).toHaveText(
        "Could not be read",
      );
      s.expect(Locator.attr("data-slot", "unread-keys")).toHaveText(
        /could not read version 1 just now/,
      );
    }),
  );

  it.effect("says when there is no environment to ask yet", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretsKeyPageNoDeps, {});
      s.loaded(
        "keys",
        new OperatorSecretsKeys({
          environments: 0,
          reading: { _tag: "NoEnvironment" },
        }),
      );
      s.expect(Locator.text("No environment to ask yet")).toExist();
      s.expect(Locator.attr("data-slot", "reseal")).toHaveText(
        /under the sealing version/,
      );
    }),
  );

  it.effect("says when no environment answered, and asks again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretsKeyPageNoDeps, {});
      s.loaded(
        "keys",
        new OperatorSecretsKeys({
          environments: 4,
          reading: { _tag: "Unanswered", asked: 3, reason: "unreachable" },
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        /No environment answered.*3 environments were asked; the last: did not answer/,
      );
      s.click(HtmlLocator.role("button", { name: "Try again" })).expectExact(
        ReadKeysAgain,
      );
      expect(s.pending[0]?.command.invalidates).toEqual([SecretsKeyTag]);
      s.resolve(ReadKeysAgain, Component.noop);
    }),
  );

  it.effect("says why the keys could not be read at all", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretsKeyPageNoDeps, {});
      s.loadFailed(
        "keys",
        new Failure({ reason: "unreachable", message: "Try again." }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        /This could not be loaded/,
      );
    }),
  );
});

describe("SecretsKeyPage: re-encrypting every environment", () => {
  it.effect(
    "asks first, with a reason, and says what will and will not happen",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SecretsKeyPageNoDeps, {});
        s.loaded("keys", rotating());
        s.click(
          HtmlLocator.role("button", { name: "Re-encrypt every environment" }),
        ).expectNone();
        s.expect(
          Locator.text("Re-encrypt every environment's secrets?"),
        ).toExist();
        s.expect(Locator.attr("data-slot", "consequences")).toHaveText(
          /No secret changes.*No customer sees anything.*running it again is harmless/,
        );
        s.expect(Locator.attr("name", "reason")).toHaveAttribute(
          "required",
          "",
        );
        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", ""]],
        }).expectNone();
        s.expect(HtmlLocator.role("alert")).toHaveText(/Give a reason/);
      }),
  );

  it.effect(
    "asks page after page, each from where the last ended, and adds them up",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(SecretsKeyPageNoDeps, {});
        story.loaded("keys", rotating());
        story
          .send(SecretsKeyPageMessage.ClickedReseal())
          .send(
            SecretsKeyPageMessage.SubmittedResealForm({
              reason: "Rotating to 2",
            }),
          )
          .expectExact(ResealSecrets);
        expect(story.pending[0]?.command.args).toEqual({
          reason: "Rotating to 2",
        });
        expect(story.pending[0]?.command.invalidates).toEqual([LogTag]);

        story.resolve(
          ResealSecrets,
          SecretsKeyPageMessage.SucceededResealSecrets({
            page: page({
              resealed: 4,
              unreadable: [{ environmentId: other, count: 1 }],
              next: other,
            }),
          }),
        );
        expect(story.pending[0]?.command.args).toEqual({
          after: other,
          reason: "Rotating to 2",
        });
        story.resolve(
          ResealSecrets,
          SecretsKeyPageMessage.SucceededResealSecrets({
            page: page({
              asked: 10,
              resealed: 2,
              notAsked: [{ environmentId: third, reason: "unreachable" }],
              next: null,
            }),
          }),
        );

        expect(story.pending).toEqual([]);
        expect(story.model.pass).toMatchObject({
          running: false,
          finished: true,
          pages: 2,
          asked: 35,
          resealed: 6,
          unreadable: [{ environmentId: other, count: 1 }],
          notAsked: [{ environmentId: third, reason: "unreachable" }],
          failure: null,
        });
      }),
  );

  it.effect(
    "stops where a page failed, and goes on from there when asked",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(SecretsKeyPageNoDeps, {});
        story.loaded("keys", rotating());
        story
          .send(SecretsKeyPageMessage.ClickedReseal())
          .send(SecretsKeyPageMessage.SubmittedResealForm({ reason: "Rotate" }))
          .expectExact(ResealSecrets);
        story.resolve(
          ResealSecrets,
          SecretsKeyPageMessage.SucceededResealSecrets({
            page: page({ resealed: 3, next: other }),
          }),
        );
        story.resolve(
          ResealSecrets,
          SecretsKeyPageMessage.FailedResealSecrets({
            message: "The service could not be reached. Try again.",
          }),
        );
        expect(story.pending).toEqual([]);
        expect(story.model.pass).toMatchObject({
          running: false,
          finished: false,
          asked: 25,
          resealed: 3,
          after: other,
          failure: "The service could not be reached. Try again.",
        });

        story
          .send(SecretsKeyPageMessage.ClickedContinue())
          .expectExact(ResealSecrets);
        expect(story.pending[0]?.command.args).toEqual({
          after: other,
          reason: "Rotate",
        });
        expect(story.model.pass?.failure).toBeNull();
        story.resolve(
          ResealSecrets,
          SecretsKeyPageMessage.SucceededResealSecrets({ page: page() }),
        );
        expect(story.model.pass).toMatchObject({
          finished: true,
          asked: 50,
        });
      }),
  );

  it.effect("shows progress against the directory while it goes", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretsKeyPageNoDeps, {});
      s.loaded("keys", rotating());
      s.click(
        HtmlLocator.role("button", { name: "Re-encrypt every environment" }),
      ).expectNone();
      s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
        entries: [["reason", "Rotate"]],
      }).expectExact(ResealSecrets);
      s.resolve(
        ResealSecrets,
        SecretsKeyPageMessage.SucceededResealSecrets({
          page: page({ resealed: 7, next: other }),
        }),
      );
      s.expect(Locator.attr("data-slot", "pass")).toHaveText(
        /Re-encrypting….*25 of 60 environments asked/,
      );
      s.expect(HtmlLocator.role("meter")).toHaveAttribute(
        "aria-valuenow",
        "41.7",
      );
      s.resolve(
        ResealSecrets,
        SecretsKeyPageMessage.FailedResealSecrets({ message: "Not now." }),
      );
      s.expect(Locator.attr("data-slot", "pass")).toHaveText(
        /Stopped.*Not now\. Continue goes on from where it stopped/,
      );
    }),
  );

  it.effect(
    "a whole pass that found nothing says every environment is under the sealing version, and an older one can be retired",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SecretsKeyPageNoDeps, {});
        s.loaded("keys", rotating());
        s.click(
          HtmlLocator.role("button", { name: "Re-encrypt every environment" }),
        ).expectNone();
        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", "Rotate"]],
        }).expectExact(ResealSecrets);
        s.resolve(
          ResealSecrets,
          SecretsKeyPageMessage.SucceededResealSecrets({
            page: page({ asked: 60 }),
          }),
        );
        s.expect(Locator.attr("data-slot", "pass")).toHaveText(
          /Every environment's secrets are under version 2/,
        );
        s.expect(Locator.attr("data-slot", "outcome")).toHaveText(
          /An older version can be retired: docs\/signatures\.md, “The secrets key's life” says how\./,
        );
        s.click(HtmlLocator.role("button", { name: "Run again" })).expectNone();
        s.expect(
          Locator.text("Re-encrypt every environment's secrets?"),
        ).toExist();
      }),
  );

  it.effect(
    "a pass that moved some says to run it again; one with problems lists them, each leading to its environment",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(SecretsKeyPageNoDeps, {});
        story.loaded("keys", rotating());
        story
          .send(SecretsKeyPageMessage.ClickedReseal())
          .send(SecretsKeyPageMessage.SubmittedResealForm({ reason: "Rotate" }))
          .expectExact(ResealSecrets);
        story.resolve(
          ResealSecrets,
          SecretsKeyPageMessage.SucceededResealSecrets({
            page: page({ resealed: 5 }),
          }),
        );
        expect(story.model.pass?.resealed).toBe(5);

        const s = yield* HtmlScene.make(SecretsKeyPageNoDeps, {});
        s.loaded("keys", rotating());
        s.click(
          HtmlLocator.role("button", { name: "Re-encrypt every environment" }),
        ).expectNone();
        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", "Rotate"]],
        }).expectExact(ResealSecrets);
        s.resolve(
          ResealSecrets,
          SecretsKeyPageMessage.SucceededResealSecrets({
            page: page({ resealed: 5 }),
          }),
        );
        s.expect(Locator.attr("data-slot", "outcome")).toHaveText(
          /Run it again to make sure/,
        );

        const problems = yield* HtmlScene.make(SecretsKeyPageNoDeps, {});
        problems.loaded("keys", rotating());
        problems
          .click(
            HtmlLocator.role("button", {
              name: "Re-encrypt every environment",
            }),
          )
          .expectNone();
        problems
          .fire(Locator.attr("data-slot", "reason-form"), "submit", {
            entries: [["reason", "Rotate"]],
          })
          .expectExact(ResealSecrets);
        problems.resolve(
          ResealSecrets,
          SecretsKeyPageMessage.SucceededResealSecrets({
            page: page({
              unreadable: [{ environmentId: other, count: 2 }],
              notAsked: [{ environmentId: third, reason: "key-unavailable" }],
            }),
          }),
        );
        problems
          .expect(Locator.attr("data-slot", "outcome"))
          .toHaveText(
            /1 environment holds secrets that did not decrypt, and 1 environment could not be asked\. An older version cannot be retired/,
          );
        problems
          .expect(Locator.attr("data-slot", "unreadable"))
          .toHaveText(new RegExp(`${other}.*2`));
        problems
          .expect(Locator.attr("data-slot", "not-asked"))
          .toHaveText(
            new RegExp(`${third}.*A key it needed could not be read`),
          );
        problems
          .expect(HtmlLocator.role("link", { name: other }))
          .toHaveAttribute("href", `/environments/${other}`);
        problems
          .expect(HtmlLocator.role("link", { name: third }))
          .toHaveAttribute("href", `/environments/${third}`);
      }),
  );

  it.effect("the Log says the action in words", () =>
    Effect.sync(() => {
      expect(action("secrets-key.reseal")).toEqual({
        text: "Re-encrypt secrets under the sealing key",
        known: true,
      });
    }),
  );
});
