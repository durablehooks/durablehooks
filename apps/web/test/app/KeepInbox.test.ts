/** A sign-in alone is not consent to bind traffic to a tenant. */
import { Address } from "@durablehooks/api/GuestInbox";
import { it } from "@durablehooks/testing/it";
import { Story } from "@effect/ui/testing";
import { expect } from "bun:test";
import { Effect } from "effect";
import {
  Claim,
  Message,
  KeepInboxNoDeps,
} from "../../src/app/components/KeepInbox.ts";
import { environmentId } from "./fixtures.ts";

it.effect(
  "only a requested, unambiguous handoff claims automatically and only once",
  () =>
    Effect.gen(function* () {
      const address = Address.make("x".repeat(43));
      const inbox = {
        address,
        url: "https://ingest.example.test/try/" + address,
      };
      for (const single of [false, true]) {
        for (const requested of [false, true]) {
          const story = yield* Story.make(KeepInboxNoDeps, {
            environmentId,
            environment: "production",
            single,
          });
          const offer = { inbox, requested, preferred: null };
          story.loaded("offer", offer);
          story.loaded("offer", offer);
          expect(story.pending).toHaveLength(single && requested ? 1 : 0);
          if (single && requested)
            expect(story.pending[0]).toMatchObject({
              command: { args: { address, environmentId } },
            });
          if (single && requested) {
            story.resolve(Claim, Message.Failed());
            story.loaded("offer", offer);
            expect(story.pending).toHaveLength(0);
          }
        }
      }
    }),
);
