/**
 * Names one `dh listen` process: made once when it starts and kept across
 * every reconnect, so the environment's object can tell the same listener
 * reconnecting from a second machine taking over (docs/relay.md, section 5).
 *
 * It names a process, not a machine or a person: it is never stored, and a
 * new `dh listen` on the same machine is a new listener.
 */
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { Schema } from "effect";

const prefixed = PrefixedId.prefix("lsn");

export const ListenerId = prefixed.schema.pipe(Schema.brand("ListenerId"));
export type ListenerId = typeof ListenerId.Type;

export const generate = prefixed.generate(ListenerId);
