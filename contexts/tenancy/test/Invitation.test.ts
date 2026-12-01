/**
 * An invitation as data: a pending one past its time is expired and
 * nothing else changes, and the links its mails carry lead to the
 * dashboard with the address they went to.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Exit, Schema } from "effect";
import {
  InvitationId,
  invitationLink,
  signUpLink,
  stateOf,
} from "../src/domain/Invitation.ts";

const now = DateTime.makeUnsafe("2026-12-01T12:00:00Z");
const later = DateTime.makeUnsafe("2026-12-08T12:00:00Z");
const earlier = DateTime.makeUnsafe("2026-11-30T12:00:00Z");

describe("Invitation", () => {
  it.effect("a pending invitation past its time is expired", () =>
    Effect.sync(() => {
      expect(stateOf("pending", later, now)).toBe("pending");
      expect(stateOf("pending", now, now)).toBe("expired");
      expect(stateOf("pending", earlier, now)).toBe("expired");
      expect(stateOf("accepted", earlier, now)).toBe("accepted");
      expect(stateOf("canceled", later, now)).toBe("canceled");
      expect(stateOf("rejected", later, now)).toBe("rejected");
    }),
  );

  it.effect("its links lead to the dashboard, with the address", () =>
    Effect.sync(() => {
      const id = Schema.decodeSync(InvitationId)("Xb3_kq-9");

      expect(
        invitationLink("https://www.example.test", id, "ines+ops@example.com"),
      ).toBe(
        "https://www.example.test/app/invitations/Xb3_kq-9?email=ines%2Bops%40example.com",
      );
      expect(signUpLink("https://www.example.test", "ines@example.com")).toBe(
        "https://www.example.test/app/sign-up?email=ines%40example.com",
      );
    }),
  );

  it.effect("an identifier is letters, digits, - and _, and nothing else", () =>
    Effect.sync(() => {
      const decode = Schema.decodeUnknownExit(InvitationId);

      expect(Exit.isSuccess(decode("aB3dE_f-9"))).toBe(true);
      for (const bad of ["", "../x", "a b", "a?b", "x".repeat(129)]) {
        expect(Exit.isFailure(decode(bad))).toBe(true);
      }
    }),
  );
});
