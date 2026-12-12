/**
 * Why an address may sign up, as `SignInPolicy` finds it: it is on the
 * deployment's own list (`listed`, `DURABLEHOOKS_SIGNUP_ALLOWLIST`), an
 * operator added it in the control plane (`added`, whether or not an
 * operator also mailed it an invitation), a member invited it to a
 * workspace and the invitation is still pending (`invited`), it is an
 * operator's own (`operator`), or none of those, on a deployment whose
 * sign-up is open to anyone (`open`, `DURABLEHOOKS_SIGNUP_OPEN`). The first
 * that holds is the answer, in that order, which is the order the policy
 * asks in, so `open` is said only of an address nothing else let in.
 *
 * Said so that a sign-up can be announced with how it was let in
 * (docs/notices.md); nothing decides anything by it.
 */
import { Schema } from "effect";

export const SignUpAdmission = Schema.Literals([
  "listed",
  "added",
  "invited",
  "operator",
  "open",
]);
export type SignUpAdmission = typeof SignUpAdmission.Type;
