/**
 * The marks the control plane sets beside a thing that is not working as
 * usual because an operator stopped it: a suspended environment, a
 * disabled account. The same words and colour on every screen, so an
 * operator who has seen one recognises it in any list.
 */
import type { Html } from "@effect/ui/html";
import { Badge } from "#ui/badge";

/** On an environment an operator suspended. */
export const SuspendedBadge = <M>(h: Html.H<M>) =>
  Badge(h, { variant: "destructive" })
    .attr("data-slot", "suspended")
    .children("Suspended");

/** On an account an operator disabled. */
export const DisabledBadge = <M>(h: Html.H<M>) =>
  Badge(h, { variant: "destructive" })
    .attr("data-slot", "disabled")
    .children("Disabled");
