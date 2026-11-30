/**
 * Why an address may sign up, as `SignInPolicy` finds it: it is on the
 * deployment's own list (`listed`, `DURABLEHOOKS_SIGNUP_ALLOWLIST`), an
 * operator added it in the control plane (`added`), or it is an operator's
 * own (`operator`). The first that holds is the answer, in that order,
 * which is the order the policy asks in.
 *
 * Said so that a sign-up can be announced with how it was let in
 * (docs/notices.md); nothing decides anything by it.
 */
import { Schema } from "effect";

export const SignUpAdmission = Schema.Literals(["listed", "added", "operator"]);
export type SignUpAdmission = typeof SignUpAdmission.Type;
