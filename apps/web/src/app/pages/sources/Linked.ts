/**
 * A section of a source's screen that a link names by its `#hash`
 * (`#test-event`, `#secret`), told to the section each time such a link
 * is followed, so one folded away opens when it is asked for by name.
 *
 * Those links come from outside the screen: a provider's sign-in lands on
 * `#test-event`, and Connections' **Set secret** on `#secret`. The Router
 * scrolls to the element and leaves it as it is, and a `details` scrolled
 * to stays shut, so the section opens itself. The Router's `changes` start
 * with where it is now, which covers the first load, and repeat for a hash
 * link followed again, so a section closed since opens again. Opening one
 * does nothing else: it never sends, sets or shows a secret.
 */
import { Router, Subscription } from "@effect/ui";
import { Effect, Stream } from "effect";

export const linked = <Msg>(id: string, message: Msg) =>
  Subscription.make("linked", id, (id) =>
    Stream.unwrap(Effect.map(Router.Router, (router) => router.changes)).pipe(
      Stream.filter((location) => location.hash === `#${id}`),
      Stream.map(() => message),
    ),
  );
