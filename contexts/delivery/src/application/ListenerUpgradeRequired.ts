/** A listener without claim IDs cannot distinguish successive jobs for one delivery. */
import { Schema } from "effect";

export class ListenerUpgradeRequired extends Schema.TaggedError<ListenerUpgradeRequired>()(
  "ListenerUpgradeRequired",
  {},
) {}
