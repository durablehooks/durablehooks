/**
 * The tags a write invalidates. A query carries the tag of what it reads,
 * and a command that changes that names the tag, so every screen showing it
 * reads it again.
 */
import { Query } from "@effect/ui";

/** Who is signed in. */
export const SessionTag = Query.Tag("session");
/** The workspaces a person is in, and their environments. */
export const PlacesTag = Query.Tag("places");
/** An environment's API keys. */
export const KeysTag = Query.Tag("keys");
/**
 * Where an environment's deliveries stand: the lists, a request's own, and
 * the counts. A replay changes all of them.
 */
export const DeliveriesTag = Query.Tag("deliveries");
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
/** The signed-in person's own passkeys. */
export const PasskeysTag = Query.Tag("passkeys");
/**
 * How the deployment signs people in. It changes only with a deploy, so
 * only a screen that could not read it asks again.
 */
export const SignInMethodsTag = Query.Tag("sign-in-methods");
