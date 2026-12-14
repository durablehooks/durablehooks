/** The browser link carries a random key. The database holds only its
 * digest and authenticated ciphertext, never proposed URLs or bodies.
 * A ticket identifies a proposal, and grants no authority to approve it. */
import { Effect, Schema } from "effect";
import { Base64Url } from "effect/encoding";

const encoder = new TextEncoder();
export const Ticket = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/),
);
const Proposal = Schema.Struct({
  args: Schema.Record(Schema.String, Schema.Json),
  summary: Schema.String,
  version: Schema.Int,
});
export const fresh = () =>
  Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
export const digest = (ticket: string) =>
  Effect.promise(async () =>
    Base64Url.encode(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", encoder.encode(ticket)),
      ),
    ),
  );
const key = async (ticket: string) =>
  crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest(
      "SHA-256",
      encoder.encode("dh-review-v1:" + ticket),
    ),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
const additionalData = (grant: string, tool: string) =>
  encoder.encode(JSON.stringify([grant, tool]));
export const seal = (
  ticket: string,
  grant: string,
  tool: string,
  proposal: typeof Proposal.Type,
) =>
  Effect.promise(async () => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: additionalData(grant, tool) },
      await key(ticket),
      encoder.encode(JSON.stringify(proposal)),
    );
    return Base64Url.encode(new Uint8Array([...iv, ...new Uint8Array(cipher)]));
  });
export const open = Effect.fn("McpTicket.open")(function* (
  ticket: string,
  grant: string,
  tool: string,
  sealed: string,
) {
  const data = yield* Effect.fromResult(Base64Url.decode(sealed));
  const json = yield* Effect.tryPromise(async () =>
    crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: data.slice(0, 12),
        additionalData: additionalData(grant, tool),
      },
      await key(ticket),
      data.slice(12),
    ),
  );
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Proposal))(
    new TextDecoder().decode(json),
  );
});
