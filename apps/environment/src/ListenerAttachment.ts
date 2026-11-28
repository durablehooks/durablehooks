/**
 * What a listener's socket carries across the object's eviction: its tag,
 * and its attachment, set when it is accepted. The attachment is who the
 * socket is to the relay's rules (`Listener.Connection`, the delivery
 * context's), and beside it the principal the API Worker let in, which is
 * the record of who is listening.
 *
 * Every decision about the sockets is made by the rules in
 * `@durablehooks/delivery/domain/Listener`; `RelaySockets.ts` reads the
 * runtime and applies them. Presence, which joins those rules' answer with
 * the principal, is put together here.
 */
import { Listening } from "@durablehooks/api/Presence";
import * as Listener from "@durablehooks/delivery/domain/Listener";
import { Principal } from "@durablehooks/tenancy/domain/Principal";
import { type DateTime, Schema } from "effect";

/** The tag every listener socket carries. */
export const listenerTag = "listener";

/** What a listener's socket carries, set when it is accepted. */
export const ListenerAttachment = Schema.Struct({
  ...Listener.Connection.fields,
  /** Set by the API Worker in a header of its own; never by the machine. */
  principal: Principal,
});
export type ListenerAttachment = typeof ListenerAttachment.Type;

/** The attachment as it is stored: plain data the runtime can clone. */
export const ListenerAttachmentWire = Schema.toCodecJson(ListenerAttachment);

/** The listener as presence reports it. */
export const listening = (
  listener: Listener.Current<unknown, ListenerAttachment>,
  now: DateTime.Utc,
): Listening => {
  const heard = Listener.heardAt(listener);
  const {
    listener: id,
    machine,
    principal,
    connectedAt,
  } = listener.connection.value;
  return new Listening({
    listener: id,
    machine,
    principal,
    connectedAt,
    heardAt: heard,
    online: Listener.isOnline(heard, now),
  });
};
