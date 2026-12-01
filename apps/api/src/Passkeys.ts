/**
 * Passkeys, by Better Auth's passkey plugin (`@better-auth/passkey`), on a
 * deployment whose relying party offers them (`RelyingParty.ts`). Beside
 * the password, never instead of it: a person signed in adds one or more,
 * names, renames and removes them, and may then sign in with one in place
 * of the password. Sign-up is unchanged, and so is the way back in when a
 * passkey is lost: the password.
 *
 * A passkey here is discoverable (`residentKey: "required"`), so signing in
 * names no address first: the browser offers the passkeys it holds for the
 * relying party. And it verifies its person (`userVerification:
 * "required"`): a PIN or a fingerprint as well as the device, since it
 * stands in for the password.
 *
 * Its ceremonies are checked against exactly the two origins the stack
 * bound (`origin`), never the request's own. The plugin's own endpoints
 * are all served: each acts only on the caller's own passkeys (it lists
 * by the session's account, and renaming and removing check whose the
 * passkey is first). Two rules are added to them:
 *
 * - **Adding one needs a browser's session.** A request that carries an
 *   `Authorization` header (`dh`'s bearer token, kept on disk) is refused,
 *   so a token taken from a laptop cannot be turned into a passkey that
 *   outlives it. Better Auth's own rule adds that the session must be
 *   fresh: made within the last day.
 * - **With mail, only a confirmed address.** Adding a passkey, and
 *   signing in with one, is refused (`EMAIL_NOT_VERIFIED`) to an account
 *   whose address is not confirmed. With mail on such an account never has
 *   a session to add one with; this covers one made before there was mail,
 *   with a session or a passkey from then.
 *
 * Everything else that guards a session guards a passkey's: it is made
 * through the same `session.create.before` hook, so a disabled account is
 * refused one. The paths are limited per client address as the others in
 * `Auth.ts` are (`limits`).
 */
import { passkey } from "@better-auth/passkey";
import { APIError, getSessionFromCtx } from "better-auth/api";
import type { RelyingParty } from "./RelyingParty.ts";

/** Where each of the plugin's endpoints is, under the sign-in system's path. */
export const paths = {
  /** Asks for a challenge to sign in with: the first call of a sign-in. */
  challenge: "/passkey/generate-authenticate-options",
  /** Answers it, signed by the passkey: the second, which signs in. */
  signIn: "/passkey/verify-authentication",
  /** Asks for the options to make a passkey with: the first call of adding one. */
  registerOptions: "/passkey/generate-register-options",
  /** Gives back the passkey the browser made: the second, which adds it. */
  register: "/passkey/verify-registration",
  list: "/passkey/list-user-passkeys",
  rename: "/passkey/update-passkey",
  remove: "/passkey/delete-passkey",
} as const;

/** What a relying party's passkeys are called in the browser's prompts. */
export const relyingPartyName = "Durablehooks";

/**
 * How many requests a minute one client address may make of each path,
 * as `perMinute` counts them. Listing is a read, and not counted.
 */
export const limits = <Rule>(perMinute: (max: number) => Rule) => ({
  // A page may ask for a challenge as it opens, and again on each try.
  [paths.challenge]: perMinute(10),
  // As many as signing in with a password allows.
  [paths.signIn]: perMinute(5),
  [paths.registerOptions]: perMinute(5),
  [paths.register]: perMinute(5),
  [paths.rename]: perMinute(10),
  [paths.remove]: perMinute(10),
});

const notConfirmed = () =>
  new APIError("FORBIDDEN", {
    code: "EMAIL_NOT_VERIFIED",
    message: "Confirm your address before using a passkey.",
  });

const needsBrowser = () =>
  new APIError("FORBIDDEN", {
    code: "PASSKEY_NEEDS_BROWSER_SESSION",
    message: "A passkey is added from a browser signed in to the dashboard.",
  });

/** The plugin for a relying party: none where it offers no passkeys. */
export const plugins = (
  party: RelyingParty,
  options: { readonly mail: boolean },
) => {
  switch (party._tag) {
    case "Off":
      return [];
    case "Planning":
      // Only so the stack migrates the plugin's table: nothing is served
      // while the stack is planned.
      return [passkey()];
    case "On":
      return [
        passkey({
          rpID: party.id,
          rpName: relyingPartyName,
          origin: [...party.origins],
          authenticatorSelection: {
            residentKey: "required",
            requireResidentKey: true,
            userVerification: "required",
          },
          authentication: {
            // Before the session is made, so an unconfirmed account gets
            // none. The plugin has already checked the signature.
            afterVerification: options.mail
              ? async ({ ctx, clientData }) => {
                  const found = await ctx.context.adapter.findOne<{
                    readonly userId: string;
                  }>({
                    model: "passkey",
                    where: [{ field: "credentialID", value: clientData.id }],
                  });
                  const user =
                    found === null
                      ? null
                      : await ctx.context.internalAdapter.findUserById(
                          found.userId,
                        );
                  if (user === null || !user.emailVerified) {
                    throw notConfirmed();
                  }
                }
              : undefined,
          },
        }),
      ];
  }
};

/**
 * The rules added to adding a passkey, run before the plugin's endpoint:
 * refuses a bearer token, and with mail an unconfirmed address.
 */
export const before = async (
  ctx: Parameters<typeof getSessionFromCtx>[0] & {
    readonly path?: string | undefined;
    readonly headers?: Headers | undefined;
  },
  options: { readonly mail: boolean },
): Promise<void> => {
  if (ctx.path !== paths.registerOptions && ctx.path !== paths.register) {
    return;
  }
  if (ctx.headers?.get("authorization")) {
    throw needsBrowser();
  }
  if (options.mail && ctx.path === paths.registerOptions) {
    const session = await getSessionFromCtx(ctx);
    // No session is the plugin's to refuse, as it refuses one anywhere.
    if (session !== null && !session.user.emailVerified) {
      throw notConfirmed();
    }
  }
};
