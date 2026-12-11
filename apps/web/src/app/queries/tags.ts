/**
 * The tags a write invalidates. A query carries the tag of what it reads,
 * and a command that changes that names the tag, so every screen showing it
 * reads it again.
 *
 * What an environment holds is also pushed: while its page is Live, a
 * change is read through the page's watcher, one read at a time
 * (`EnvironmentPage`'s `ReadAgain`), and a command there invalidates none
 * of it (`unlessPushed`), since invalidating restarts a read in flight.
 */
import { Query } from "@effect/ui";

/** Who is signed in. */
export const SessionTag = Query.Tag("session");
/** The workspaces a person is in, and their environments. */
export const PlacesTag = Query.Tag("places");
/** An environment's API keys. */
export const KeysTag = Query.Tag("keys");
/**
 * Where an environment's deliveries stand: the lists and the counts. A
 * replay changes all of them. Not a request's own page, which most changes
 * are not about (`RequestTag`).
 */
export const DeliveriesTag = Query.Tag("deliveries");
/**
 * Every request's own timeline (`GetTimeline`). A tag is a name, the same
 * for every request, so one request's own is its entry (`GetTimeline.ts`,
 * `requestOwn`): a change about one request reads only its page, and this
 * is for a change that cannot say which.
 */
export const RequestTag = Query.Tag("request");
/**
 * An environment's issues: the list, one issue, and the count the sidebar
 * shows. An attempt can open, count in or resolve one, and a person
 * acknowledges and resolves them.
 */
export const IssuesTag = Query.Tag("issues");
/** The routing an environment has applied. */
export const RoutingTag = Query.Tag("routing");
/**
 * What verification says: a request's verdict, the sources' secrets and
 * state, and a destination's signing secret's. A secret set, rolled or
 * removed changes them, and so does a held request checked again.
 */
export const VerificationTag = Query.Tag("verification");
/**
 * Invitations to a workspace: those it has pending, and the one a person
 * was sent. Inviting, sending again, revoking, accepting and declining
 * change them.
 */
export const InvitationsTag = Query.Tag("invitations");
/**
 * The person's own saved views of an environment's lists. Saving,
 * renaming, saving again and removing one change them. Not in the
 * environment's change log: they are the control database's.
 */
export const SavedViewsTag = Query.Tag("saved-views");
/**
 * Who an environment's alerts go to. Not in the change log: a change made
 * here is read again by the command that made it, and nothing is pushed.
 */
export const AlertsTag = Query.Tag("alerts");
/**
 * A workspace's plan and what it used in the period, from the ledger. Not
 * in any environment's change log, and nothing the dashboard does changes
 * it: it is read again each minute, and when a read that failed is tried
 * again.
 */
export const UsageTag = Query.Tag("usage");
/** The signed-in person's own passkeys. */
export const PasskeysTag = Query.Tag("passkeys");
/**
 * How the deployment signs people in. It changes only with a deploy, so
 * only a screen that could not read it asks again.
 */
export const SignInMethodsTag = Query.Tag("sign-in-methods");

/**
 * What a command in an environment invalidates: nothing while what it
 * changes is pushed to the page (`pushed`, from `WatchRules.pushes`), since
 * the page reads the change it is pushed, and invalidating would restart
 * that read in flight; `targets` otherwise, so the person sees their own
 * change at once while the page polls.
 */
export const unlessPushed = (
  pushed: boolean,
  targets: ReadonlyArray<Query.Target>,
): ReadonlyArray<Query.Target> => (pushed ? [] : targets);
