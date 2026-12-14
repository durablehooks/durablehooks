/** Reading the operation log or substituting another grant must never
 * disclose the proposed data or turn it into a different approved action. */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import * as Ticket from "../src/McpTicket.ts";

it.effect(
  "only the original link opens the proposal for the exact grant and action",
  () =>
    Effect.gen(function* () {
      const link = Ticket.fresh();
      const input = {
        args: { body: "private-sample", confirmed: true },
        summary: "test",
        version: 2,
      };
      const sealed = yield* Ticket.seal(link, "grant", "test_custom", input);
      expect(sealed).not.toContain("private-sample");
      expect(yield* Ticket.open(link, "grant", "test_custom", sealed)).toEqual(
        input,
      );
      const id = yield* Ticket.digest(link);
      for (const [key, grant, tool] of [
        [id, "grant", "test_custom"],
        [link, "other", "test_custom"],
        [link, "grant", "publish_event"],
      ] as const)
        yield* Ticket.open(key, grant, tool, sealed).pipe(Effect.flip);
    }),
);
