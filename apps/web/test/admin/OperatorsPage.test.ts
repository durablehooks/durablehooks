/**
 * The Operators screen: where the list is kept and how it is changed (the
 * Read-only badge's tooltip, a child drawn by its own scene), each
 * address with its account or none yet, the operator looking marked, and
 * what it says when the list could not be read. It is given what its query
 * would have had.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { OperatorAddress } from "@durablehooks/tenancy/domain/OperatorAddress";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import { OperatorsPageNoDeps } from "../../src/admin/pages/operators/OperatorsPage.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import { now, operator, person } from "./fixtures.ts";

const you = new OperatorAddress({
  email: operator.email,
  person: person({
    id: operator.userId,
    email: operator.email,
    name: "Olu Operator",
  }),
  you: true,
});

const colleague = new OperatorAddress({
  email: "sam@example.test",
  person: person({
    id: UserId.make("usr_sam"),
    email: "Sam@Example.test",
    name: "Sam",
    disabledAt: DateTime.makeUnsafe("2026-11-27T09:00:00Z"),
    lastActiveAt: null,
  }),
  you: false,
});

const newcomer = new OperatorAddress({
  email: "founder@example.test",
  person: null,
  you: false,
});

const open = () => HtmlScene.make(OperatorsPageNoDeps, { now });

/** The props a child component under `key` was given, found in the scene's tree. */
const childProps = (root: unknown, key: string): unknown => {
  const pending: Array<unknown> = [root];
  while (pending.length > 0) {
    const node = pending.pop() as {
      readonly _tag?: string;
      readonly key?: string;
      readonly props?: unknown;
      readonly children?: ReadonlyArray<unknown>;
    } | null;
    if (node === null || typeof node !== "object") continue;
    if (node._tag === "Child" && node.key === key) return node.props;
    pending.push(...(node.children ?? []));
  }
  return undefined;
};

describe("OperatorsPage", () => {
  it.effect(
    "says the list is the secret in Cloudflare, set by the bootstrap and never here, and how soon",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("operators", [you]);

        s.expect(Locator.attr("data-slot", "where")).toExist();
        expect(childProps(s.root, "read-only")).toMatchObject({
          text: "Read-only",
          tip: expect.stringMatching(
            /DURABLEHOOKS_OPERATORS secret in the account's Secrets Store, set by bun run bootstrap with the whole list; a change applies within 30 seconds/,
          ),
        });
        // Read-only: nothing on the screen changes anything.
        s.expect(HtmlLocator.role("button")).toHaveCount(0);
        s.expect(Locator.tag("form")).toHaveCount(0);
      }),
  );

  it.effect(
    "shows each address in the list's order, opens the person who has an account, and says who has none yet",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("operators", [you, colleague, newcomer]);

        s.expect(HtmlLocator.role("row")).toHaveCount(4);
        s.expect(
          HtmlLocator.role("link", { name: "operator@example.test" }),
        ).toHaveAttribute("href", "/people/usr_operator");
        s.expect(
          HtmlLocator.role("link", { name: "sam@example.test" }),
        ).toHaveAttribute("href", "/people/usr_sam");
        s.expect(Locator.text("Olu Operator")).toExist();
        // An operator's account an operator disabled before it was listed.
        s.expect(Locator.attr("data-slot", "disabled")).toHaveCount(1);

        // No account: no link, and what that means.
        s.expect(Locator.text("founder@example.test")).toExist();
        s.expect(
          HtmlLocator.role("link", { name: "founder@example.test" }),
        ).toBeAbsent();
        s.expect(Locator.attr("data-slot", "no-account")).toHaveCount(1);
        s.expect(Locator.attr("data-slot", "no-account")).toHaveText(
          "No account",
        );
        s.expect(Locator.attr("data-slot", "no-account")).toHaveAttribute(
          "title",
          "May sign up, as an operator",
        );
      }),
  );

  it.effect("marks the operator looking, and nobody else", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("operators", [colleague, you, newcomer]);

      s.expect(Locator.attr("data-slot", "you")).toHaveCount(1);
      s.expect(Locator.attr("data-slot", "you")).toHaveText("You");
      s.expect(Locator.attr("data-you", "")).toHaveCount(1);
      s.expect(Locator.attr("data-you", "")).toHaveText(
        /operator@example\.test/,
      );
    }),
  );

  it.effect("says when the list could not be read, and while it loads", () =>
    Effect.gen(function* () {
      const loading = yield* open();
      loading.keepPending("operators");
      loading.expect(Locator.text("Loading…")).toExist();

      const failed = yield* open();
      failed.loadFailed(
        "operators",
        new Failure({
          reason: "unreachable",
          message: "The service could not be reached. Try again.",
        }),
      );
      failed
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/This could not be loaded/);
      failed
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/The service could not be reached/);
    }),
  );

  it.effect("says plainly if the list is empty", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("operators", []);

      s.expect(Locator.text("Nobody is an operator")).toExist();
    }),
  );
});
