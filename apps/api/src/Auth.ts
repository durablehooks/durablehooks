/**
 * Sign-in, by Better Auth on the control database.
 *
 * Accounts are email and password. Sign-up is closed: only an allowed
 * address can create an account. An address is allowed if it is on the
 * deployment's optional list (`DURABLEHOOKS_SIGNUP_ALLOWLIST`, addresses
 * separated by commas, so no address is ever written in this repository,
 * decoded as `SignupPolicy`, so a malformed list stops the deploy), if an
 * operator added it in the control plane, which needs no deploy, or if it
 * is an operator's own. The last is how the first operator gets in: the
 * operators' list is the `DURABLEHOOKS_OPERATORS` secret in the account's
 * Secrets Store, bound here read-only as the admin Worker binds it
 * (`OperatorListSecret`), and read at most every 30 seconds. With no list
 * and nobody added, only an operator can sign up.
 *
 * An account an operator disabled is refused a new session, whatever
 * signs it in: a password, a code that confirms its address, or
 * `dh login`'s device flow, which all make their session through Better
 * Auth's `session.create.before` hook. The control plane ends the sessions
 * it already had, so nothing has to check on every request. Better Auth
 * keeps no session in a cookie here (it caches one only when told to, or
 * when it has no database), so a deleted session stops working with the
 * next request.
 *
 * Both questions are `SignInPolicy`'s, asked of the control database and
 * the operators' list from inside Better Auth's hooks. A database or a list
 * that cannot answer is a 503, the way a store that cannot answer is
 * reported below: never an open door.
 *
 * **Mail.** A deployment that names a sender (`DURABLEHOOKS_MAIL_FROM`,
 * `@durablehooks/email`) sends account mail through Cloudflare Email
 * Sending, with Better Auth's `emailOTP` plugin. Then an address must be
 * confirmed before its account gets a session: signing up sends a code of
 * six digits and answers with no session, and signing in to an account
 * whose address is not confirmed is refused and sends a code (which is how
 * accounts made before there was mail are confirmed). Entering the code,
 * with the password the account is to have, confirms the address and
 * signs the person in, and that password becomes the account's before the
 * address is marked confirmed (`beforeEmailVerification`): the password
 * that counts is the one given by whoever proves the mailbox. A sign-up
 * over an unconfirmed account leaves its credential alone, so a sign-up
 * someone else made for the address first keeps nothing of theirs once
 * the owner confirms it. A forgotten password is
 * reset with a code sent to the address, and resetting ends every session
 * the account had. A code works for 10 minutes and is void after 3 wrong
 * tries; asking again while it works sends the same code, good for 10
 * minutes from then, so a code already sent is never voided by asking
 * twice. It is stored encrypted, and never logged or put in a span. No
 * address is sent more than one code a minute or five an hour, however it
 * is asked for (`AccountMails`; a local stack may shorten the minute,
 * `SignInWaits.ts`). Since a used-up code is replaced with a
 * new one whether or not its mail is sent, it is not the tries a code
 * allows that bound guessing: no address has a code tried more than
 * fifteen times an hour (`CodeTries`), counted for any address, with an
 * account or not, and one more is a 429 (`TOO_MANY_CODE_TRIES`) before the
 * code is looked at. A mail that could not be sent is a 503 where the
 * answer already depends on the account (signing in unconfirmed, with its
 * password) and on sign-up, never a silent success there; asking for a
 * code again or for a reset answers the same for every address, a mail
 * that could not be sent included, and the failure is logged. With no
 * sender there is no mail and none of this: accounts work
 * as they did before, and `/v1/sign-in` says so to the dashboard.
 *
 * With mail, Better Auth answers a sign-up for an address that has an
 * account exactly as one for a new address, so sign-up does not say who
 * has an account, except while mail cannot be sent (the 503 above); asking
 * for a reset or a code says nothing of it even then. A sign-up for an address
 * that may not sign up is still refused with a 403, before Better Auth
 * looks the address up.
 *
 * **Limits.** Signing in with a password or a passkey, signing up, asking
 * for a code, entering one, resetting a password, and adding, renaming and
 * removing a passkey are limited per client address,
 * counted in the control database (Better Auth's `rateLimit` table), so a
 * limit holds across every isolate. The address is `cf-connecting-ip`,
 * which Cloudflare sets on every request it passes to a Worker, replacing
 * any a client sent; the web and admin Workers pass it on with the rest of
 * the headers. A request without one, or with a loopback address (what the
 * local simulator gives every request), is not counted, so local stacks and
 * the tests are never limited unless they say who they are. Nothing else
 * is counted: reading the session, which the API and admin Workers do on
 * every request, never writes to the database for it.
 *
 * A new account and a new workspace are announced to whoever runs the
 * service (docs/notices.md): `SignedUp` from `user.create.after`, with how
 * the address was let in, which the `before` hook found out and left on
 * the request's context for it, and `WorkspaceCreated` from the
 * organization plugin's `afterCreateOrganization`. Each is put on the
 * notices queue (the Worker's `Notices`, `QueuedNotices`), which never
 * fails and gives up after a second, so neither can fail or hold up what
 * it announces. A sign-up's
 * notice is sent in the background: Better Auth hands it to
 * `runInBackground`, which Alchemy keeps the request alive for with
 * workerd's `waitUntil` once the answer has gone. The organization
 * plugin's hook is given no context to do that with, so a new workspace's
 * notice is waited for, a queue send of a few milliseconds. So is a
 * sign-up's on a deployment with mail, which waits for its background
 * work (below), so that nothing is left running once the answer has gone.
 * Every account is made through `user.create.before`, whether its address
 * was listed, added, invited or an operator's, so each is announced once;
 * a code and a passkey never make one.
 *
 * A workspace is a Better Auth organization. With billing on, a person owns
 * at most two on Free: the organization plugin's `beforeCreateOrganization`
 * refuses a third with a 403 (`PLAN_LIMIT_REACHED`, the limit's own words,
 * `PlanLimits.ts`), whichever way it is asked, the API's `POST
 * /v1/workspaces` (which asks first, for a typed refusal) or the plugin's
 * own route. The bearer plugin lets a client
 * without cookies, such as the CLI, send its session token in the
 * `Authorization` header.
 *
 * **Invitations.** With mail, a member may invite someone into a workspace:
 * the organization plugin's own invitations, which last 7 days, of which an
 * address has one pending per workspace (inviting it again replaces it),
 * and which only an account whose address is confirmed may accept or
 * decline. They are served as the API's own endpoints (`Invitations`,
 * under `/v1`), which decide who may with `Access` and then call the
 * plugin's server API as the person asking. The plugin's own invitation
 * endpoints are not served on any deployment (`invitationPaths`), so they
 * are no way around those rules, and the plugin mails nothing itself: the
 * mail is ours (`InvitationMails`). An address with a pending invitation
 * may sign up (`SignInPolicy`, `InvitedAddresses`); with no mail there are
 * no invitations, and one stored before lets nobody in.
 *
 * **Passkeys.** Where the stack's addresses allow one rule for good
 * (`RelyingParty.ts`: its domain, or `localhost`), a person signed in may
 * add passkeys and then sign in with one instead of the password
 * (`Passkeys.ts`). Elsewhere, as on `workers.dev` addresses, the plugin is
 * not loaded and none of its paths is served, so nobody makes a passkey
 * that a move to the domain would void; `/v1/sign-in` says which. A
 * passkey's session is made through the same hook as every other, so a
 * disabled account is refused one, and with mail only a confirmed address
 * may add or use one. The plugin's table is migrated on every deployment,
 * since the stack is planned before the addresses are known.
 *
 * The CLI signs in through the browser, with OAuth device authorization
 * (RFC 8628): `dh login` asks for a code, the person approves it in the
 * dashboard while signed in there, and the CLI is given a session of its
 * own.
 *
 * The dashboard is served from the web Worker's origin, which passes sign-in
 * requests on to this one. So that origin, which the stack gives this Worker
 * (`WebOrigin.ts`), is trusted here by name, and the session cookie it gets
 * is its own. The control plane's admin Worker passes on its operators'
 * sign-in the same way, from its own origin (`AdminOrigin.ts`), which is
 * trusted by name too. Sessions last 30 days and each day of use extends
 * them, so a terminal that is used stays signed in.
 *
 * Better Auth's base URL is this Worker's own address, as Alchemy binds it
 * (`Cloudflare.Worker.URL`), never one taken from a request. Left unset,
 * Better Auth would trust each request's own origin as well, and decide
 * whether cookies are `Secure` from `NODE_ENV` rather than from the
 * address it is served at.
 *
 * Better Auth's statements go through `RetryingD1`, as ours do, so a
 * statement D1 turned away for now is sent again. One that still cannot
 * run is thrown as an `APIError` 503: Better Auth passes an `APIError` on
 * through its own error handling and answers with its status, where any
 * other error becomes a 500 (or, on sign-up, a 422 that blames the caller).
 */
import { BetterAuth } from "@alchemy.run/better-auth";
import { CloudflareD1 } from "@alchemy.run/better-auth/CloudflareD1";
import { Database } from "@alchemy.run/better-auth/Database";
import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  defineRequestState,
  tryGetCurrentAuthEndpointContext,
} from "@better-auth/core/context";
import type * as runtime from "@cloudflare/workers-types";
import * as DeviceAuthorization from "@durablehooks/api/DeviceAuthorization";
import * as CodeMailRepositoryD1 from "@durablehooks/d1/CodeMailRepositoryD1";
import * as CodeTryRepositoryD1 from "@durablehooks/d1/CodeTryRepositoryD1";
import * as InvitedAddressesD1 from "@durablehooks/d1/InvitedAddressesD1";
import { Plans } from "@durablehooks/billing/application/Plans";
import * as BillingSettings from "@durablehooks/billing/domain/BillingSettings";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as ControlDatabaseResource from "@durablehooks/d1/ControlDatabaseResource";
import * as PeopleRepositoryD1 from "@durablehooks/d1/PeopleRepositoryD1";
import * as RetryingD1 from "@durablehooks/d1/RetryingD1";
import * as SignUpAllowlistRepositoryD1 from "@durablehooks/d1/SignUpAllowlistRepositoryD1";
import * as WorkspacePlanRepositoryD1 from "@durablehooks/d1/WorkspacePlanRepositoryD1";
import * as WorkspaceSizesD1 from "@durablehooks/d1/WorkspaceSizesD1";
import * as AccountMailer from "@durablehooks/email/AccountMailer";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Notices } from "@durablehooks/notices/application/Notices";
import {
  type Notice,
  SignedUp,
  WorkspaceCreated,
} from "@durablehooks/notices/domain/Notice";
import * as OperatorListSecret from "@durablehooks/secrets-store/OperatorListSecret";
import { AccountMails } from "@durablehooks/tenancy/application/AccountMails";
import { CodeTries } from "@durablehooks/tenancy/application/CodeTries";
import { InvitedAddresses } from "@durablehooks/tenancy/application/InvitedAddresses";
import { Mailer } from "@durablehooks/tenancy/application/Mailer";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { Operators } from "@durablehooks/tenancy/application/Operators";
import { SignInPolicy } from "@durablehooks/tenancy/application/SignInPolicy";
import { WorkspaceSizes } from "@durablehooks/tenancy/application/WorkspaceSizes";
import {
  type AccountMail,
  codeLength,
  codeLifetime,
  codeTries,
  PasswordResetCode,
  VerificationCode,
} from "@durablehooks/tenancy/domain/AccountMail";
import { invitationLifetime } from "@durablehooks/tenancy/domain/Invitation";
import {
  SignupAllowlist,
  SignupPolicy,
} from "@durablehooks/tenancy/domain/SignupPolicy";
import type { SignUpAdmission } from "@durablehooks/tenancy/domain/SignUpAdmission";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { RuntimeContext } from "alchemy";
import type { User } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import {
  bearer,
  deviceAuthorization,
  emailOTP,
  organization,
} from "better-auth/plugins";
import {
  Config,
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { clientAddress } from "./ClientAddress.ts";
import * as PlanLimits from "./PlanLimits.ts";
import * as Passkeys from "./Passkeys.ts";
import * as RelyingParty from "./RelyingParty.ts";
import * as SignInWaits from "./SignInWaits.ts";
import { trustedOrigins } from "./TrustedOrigins.ts";

/** Where Better Auth's own endpoints are served. */
export const basePath = "/api/auth";

/**
 * The deployment's sign-up list, which it need not have. A list that does
 * not decode stops the deploy (`SignupAllowlist`); unset, nobody is on it.
 */
const allowlist = Config.schema(
  SignupAllowlist,
  "DURABLEHOOKS_SIGNUP_ALLOWLIST",
).pipe(Config.withDefault(SignupPolicy.closed));

const signUpClosed = () =>
  new APIError("FORBIDDEN", { message: "Sign-up is closed." });

const accountDisabled = () =>
  new APIError("FORBIDDEN", {
    code: "ACCOUNT_DISABLED",
    message: "This account is disabled.",
  });

const unavailable = (cause: unknown) =>
  new APIError(
    "SERVICE_UNAVAILABLE",
    {
      code: "SERVICE_UNAVAILABLE",
      message: "Sign-in unavailable. Try again.",
      cause,
    },
    { "retry-after": "1" },
  );

/** A workspace past what the person's plans allow, as the API words it. */
const planLimitReached = (message: string) =>
  new APIError("FORBIDDEN", { code: "PLAN_LIMIT_REACHED", message });

/** What a request that should have sent a mail, and could not, answers. */
const mailNotSent = () =>
  new APIError(
    "SERVICE_UNAVAILABLE",
    {
      code: "MAIL_NOT_SENT",
      message: "Code not sent. Try again.",
    },
    { "retry-after": "1" },
  );

/**
 * What a code entered for an address that had its tries for the hour
 * answers, before the code is looked at: the same for any address, with an
 * account or not.
 */
const codeTriesUsed = (retryAfter: number) =>
  new APIError(
    "TOO_MANY_REQUESTS",
    {
      code: "TOO_MANY_CODE_TRIES",
      message: "Too many code attempts for this address. Try again in an hour.",
    },
    { "retry-after": String(retryAfter) },
  );

/**
 * The longest address a try at a code is counted for. This hook sees the
 * body before Better Auth checks it, and every address it is given becomes
 * a row's key (`code_tries`), so a text no mailbox can have is refused
 * rather than stored. 320 is the most an address can be: 64 before the
 * `@`, 255 after.
 */
const longestAddress = 320;

/** What a code entered for a text too long to be an address answers. */
const addressTooLong = () =>
  new APIError("BAD_REQUEST", {
    code: "INVALID_EMAIL",
    message: "Invalid email",
  });

/**
 * Runs an Effect from inside Better Auth, whose hooks and callbacks are
 * promises outside any fiber: in a scope of its own, which is all a
 * statement on the control database needs, logged if it fails.
 */
const run = <A, E>(
  effect: Effect.Effect<A, E, never>,
  failed: string,
): Promise<Exit.Exit<A, E>> =>
  Effect.runPromise(
    effect.pipe(
      Effect.scoped,
      Effect.tapCause((cause) => Effect.logError(failed, cause)),
      Effect.exit,
    ),
  );

/** Asks the policy from inside a hook: its answer, or thrown as a 503. */
const ask = async <A>(
  question: Effect.Effect<A, PersistenceError>,
): Promise<A> => {
  const exit = await run(question, "the sign-in policy could not be read");
  if (Exit.isFailure(exit)) {
    throw unavailable(exit.cause);
  }
  return exit.value;
};

/** A time Better Auth gave, or now if it gave none that reads as one. */
const timeOf = (given: unknown) =>
  Option.match(
    DateTime.make(
      given instanceof Date || typeof given === "string" ? given : NaN,
    ),
    {
      onNone: () => DateTime.now,
      onSome: (at) => Effect.succeed(DateTime.toUtc(at)),
    },
  );

/**
 * Sends a notice from inside a Better Auth hook, outside any fiber. Making
 * it cannot fail the hook either: a notice that cannot be made is logged
 * and dropped, as one that cannot be sent is. With `background`, Better
 * Auth's `runInBackground`, the hook returns at once and the request is
 * kept alive until the send ends; without, the send is waited for, and
 * gives up after a second (`QueuedNotices.sendTimeout`).
 */
const notify = (
  notices: Notices["Service"],
  notice: Effect.Effect<Notice>,
  background?: (sending: Promise<unknown>) => void,
): Promise<void> => {
  const sending = Effect.runPromise(
    notice.pipe(
      Effect.flatMap(notices.send),
      Effect.catchCause((cause) =>
        Effect.logWarning("a notice could not be made; it is dropped", cause),
      ),
    ),
  );
  if (background === undefined) {
    return sending;
  }
  background(sending);
  return Promise.resolve();
};

/**
 * Whether a request is counted against a limit: only one Cloudflare says
 * the client address of, and not a loopback address, which no client on
 * the internet has and the local simulator gives every request.
 */
const counted = (request: Request): boolean =>
  Option.isSome(clientAddress(request.headers.get("cf-connecting-ip")));

/** At most `max` requests a minute from one client address. */
const perMinute = (max: number) => (request: Request) =>
  counted(request) ? { window: 60, max } : (false as const);

/**
 * The sign-in system's paths where a mail that could not be sent is a 503,
 * looked at after they run: the ones whose answer already differs for an
 * address with an account. Signing in unconfirmed needs the account's
 * password to be sent a code. A sign-up is answered alike for a new
 * address and one with an account, so a 503 there does say which an
 * address is, while mail is down (docs/definition.md, Known gaps); it is
 * kept because a person signing up must learn their code did not go.
 *
 * Asking for a code again (`/email-otp/send-verification-otp`) and for a
 * reset (`/email-otp/request-password-reset`) are not here: each answers
 * the same for an address with no account, which is sent nothing, so a
 * mail that could not be sent is logged and the answer is the ordinary
 * one. The page says the code may take a minute, and to ask again.
 */
const mailPaths = new Set(["/sign-up/email", "/sign-in/email"]);

/**
 * The sign-in system's served paths that check a code for the address in
 * their body. Each takes one of the address's tries for the hour
 * (`CodeTries`) before Better Auth sees the code.
 */
const codePaths = new Set([
  "/email-otp/verify-email",
  "/email-otp/check-verification-otp",
  "/email-otp/reset-password",
]);

/**
 * Better Auth's paths that a deployment with mail does not serve: signing
 * in by code alone, changing an address by code, links instead of codes,
 * and a deprecated twin of the reset request. A code here confirms an
 * address or resets a password, nothing else.
 */
const notServed = [
  "/sign-in/email-otp",
  "/email-otp/request-email-change",
  "/email-otp/change-email",
  "/forget-password/email-otp",
  "/send-verification-email",
  "/verify-email",
  "/request-password-reset",
  "/reset-password",
];

/**
 * The organization plugin's invitation endpoints, which no deployment
 * serves: invitations are the API's own endpoints (`ApiWorker.ts`), which
 * call the plugin's server API, which this does not stop. Served, these
 * would let a member invite, list and answer by the plugin's rules
 * instead of ours, and with mail off would make invitations at all.
 */
const invitationPaths = [
  "/organization/invite-member",
  "/organization/accept-invitation",
  "/organization/reject-invitation",
  "/organization/cancel-invitation",
  "/organization/get-invitation",
  "/organization/list-invitations",
  "/organization/list-user-invitations",
];

/**
 * Whether the request being handled tried to send a mail and could not.
 * Better Auth calls the mail callback through `runInBackgroundOrAwait`,
 * which logs and swallows whatever it throws, so the callback marks the
 * request here and the `after` hook turns the mark into a 503 on the paths
 * where that says nothing new (`mailPaths`).
 */
const mailFailed = defineRequestState(() => ({ failed: false }));

/**
 * The password given with a code that confirms an address, kept for the
 * request between the `before` hook, which reads it from the body, and
 * `beforeEmailVerification`, which sets it as the account's before the
 * address is marked confirmed. Redacted, and never logged.
 */
const confirming = defineRequestState(() => ({
  password: undefined as Redacted.Redacted<string> | undefined,
}));

/** The password a code's body gives, if it gives one as text. */
const decodePassword = Schema.decodeUnknownOption(
  Schema.Struct({ password: Schema.String }),
);

/** A refusal of the password given with a code, before the code is seen. */
const passwordRefused = (code: string, message: string) =>
  new APIError("BAD_REQUEST", { code, message });

/** The address a sign-up, or a code entered, is for, if its body gives one. */
const decodeAddress = Schema.decodeUnknownOption(
  Schema.Struct({ email: Schema.String }),
);

/** The mail for a code Better Auth asks to have sent, if it is one we send. */
const mailOf = (data: {
  readonly email: string;
  readonly otp: string;
  readonly type: string;
}): Option.Option<() => AccountMail> => {
  const code = Redacted.make(data.otp);
  switch (data.type) {
    case "email-verification":
      return Option.some(() => new VerificationCode({ to: data.email, code }));
    case "forget-password":
      return Option.some(() => new PasswordResetCode({ to: data.email, code }));
    default:
      // Signing in by code and changing an address are not served
      // (`notServed`), so their codes are never sent.
      return Option.none();
  }
};

/** Better Auth's options for a deployment that sends mail. */
const withMail = (
  mails: AccountMails["Service"],
  tries: CodeTries["Service"],
  policy: SignInPolicy["Service"],
) => {
  /**
   * Takes one of an address's tries at a code, or refuses the request
   * before Better Auth looks at the code: a 429 for an address that had its
   * tries, a 503 for a count that could not be kept, never a yes.
   */
  const takeTry = async (address: string) => {
    const exit = await run(
      tries.take(address).pipe(
        Effect.map(() => Option.none<number>()),
        Effect.catchTag("CodeTriesUsed", (used) =>
          Effect.succeed(Option.some(used.retryAfter)),
        ),
      ),
      "a code's try could not be counted",
    );
    if (Exit.isFailure(exit)) {
      throw unavailable(exit.cause);
    }
    if (Option.isSome(exit.value)) {
      throw codeTriesUsed(exit.value.value);
    }
  };

  /**
   * Makes `password` the account's own, as a reset does. One that differs
   * from the stored one ends the account's sessions first: they were made
   * with a password the mailbox's owner may never have chosen. A store
   * that cannot answer is a 503.
   */
  const setPassword = async (
    context: NonNullable<
      ReturnType<typeof tryGetCurrentAuthEndpointContext>
    >["context"],
    userId: string,
    password: string,
  ) => {
    try {
      const credential =
        await context.internalAdapter.findCredentialAccount(userId);
      const same =
        typeof credential?.password === "string" &&
        (await context.password.verify({
          hash: credential.password,
          password,
        }));
      if (same) {
        return;
      }
      const hash = await context.password.hash(password);
      await context.internalAdapter.deleteUserSessions(userId);
      if (credential === null || credential === undefined) {
        await context.internalAdapter.createAccount({
          userId,
          providerId: "credential",
          accountId: userId,
          password: hash,
        });
      } else {
        await context.internalAdapter.updatePassword(userId, hash);
      }
    } catch (error) {
      if (error instanceof APIError) {
        throw error;
      }
      throw unavailable("the password could not be set");
    }
  };

  /** Sends a code Better Auth made, and marks the request if it could not. */
  const deliver = async (data: {
    readonly email: string;
    readonly otp: string;
    readonly type: string;
  }) => {
    const mail = mailOf(data);
    if (Option.isNone(mail)) {
      return;
    }
    const exit = await run(
      Effect.flatMap(Effect.sync(mail.value), mails.send),
      "a code could not be mailed",
    );
    if (Exit.isFailure(exit)) {
      (await mailFailed.get()).failed = true;
    }
  };

  return {
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      // A sign-up for an address whose account is not confirmed yet, such
      // as one whose first code could not be sent, sends a code again. It
      // answers as every sign-up does, so it says nothing of the account.
      onExistingUserSignUp: async (
        { user }: { readonly user: User },
        request?: Request,
      ) => {
        if (user.emailVerified) {
          return;
        }
        // The plugin's own sender, as signing in unconfirmed uses it: the
        // same code while it works, and one mail a minute at most.
        const send =
          tryGetCurrentAuthEndpointContext()?.context.options.emailVerification
            ?.sendVerificationEmail;
        await send?.({ user, url: "", token: "" }, request);
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      // Entering the code is what signs a new account in.
      autoSignInAfterVerification: true,
      // Called once the code has verified and before the address is marked
      // confirmed: the account's password becomes the one given with the
      // code, by whoever proved the mailbox, never one a sign-up for
      // someone else's address chose. Anything that stops it stops the
      // confirming too, and no session is made.
      beforeEmailVerification: async (user: User) => {
        const given = (await confirming.get()).password;
        if (given === undefined) {
          throw passwordRefused(
            "PASSWORD_REQUIRED",
            "Enter the password the account is to have with the code.",
          );
        }
        const endpoint = tryGetCurrentAuthEndpointContext();
        if (endpoint === undefined) {
          throw unavailable("no sign-in context while confirming an address");
        }
        await setPassword(endpoint.context, user.id, Redacted.value(given));
      },
    },
    plugins: [
      emailOTP({
        otpLength: codeLength,
        expiresIn: Duration.toSeconds(codeLifetime),
        allowedAttempts: codeTries,
        // Encrypted with the sign-in system's secret, so that asking again
        // can send the same code ("reuse") instead of voiding the one the
        // person may already be reading.
        storeOTP: "encrypted",
        resendStrategy: "reuse",
        // Codes confirm an address with an account, never make one.
        disableSignUp: true,
        // Confirming an address is by code, not by link: sign-up, sign-in
        // and asking again all send one.
        overrideDefaultEmailVerification: true,
        sendVerificationOTP: deliver,
      }),
    ],
    disabledPaths: notServed,
    hooks: {
      // A code entered takes one of its address's tries first, so guessing
      // is bounded per address however many codes it was sent.
      //
      // Sign-up is refused for an address that may not sign up before
      // Better Auth runs: with addresses to confirm, it would otherwise
      // answer as if the account were made, and nobody would ever be sent a
      // code.
      before: async (ctx: {
        readonly path?: string;
        readonly body?: unknown;
        readonly context: {
          readonly password: {
            readonly config: {
              readonly minPasswordLength: number;
              readonly maxPasswordLength: number;
            };
          };
        };
      }) => {
        if (ctx.path !== undefined && codePaths.has(ctx.path)) {
          // A code that confirms an address comes with the password the
          // account is to have: checked before the code is looked at or a
          // try taken, alike for any address.
          if (ctx.path === "/email-otp/verify-email") {
            const given = decodePassword(ctx.body);
            const { minPasswordLength, maxPasswordLength } =
              ctx.context.password.config;
            if (Option.isNone(given)) {
              throw passwordRefused(
                "PASSWORD_REQUIRED",
                "Enter the password the account is to have with the code.",
              );
            }
            if (given.value.password.length < minPasswordLength) {
              throw passwordRefused("PASSWORD_TOO_SHORT", "Password too short");
            }
            if (given.value.password.length > maxPasswordLength) {
              throw passwordRefused("PASSWORD_TOO_LONG", "Password too long");
            }
            (await confirming.get()).password = Redacted.make(
              given.value.password,
            );
          }
          const body = decodeAddress(ctx.body);
          if (Option.isSome(body)) {
            if (body.value.email.length > longestAddress) {
              throw addressTooLong();
            }
            await takeTry(body.value.email);
          }
          return;
        }
        if (ctx.path !== "/sign-up/email") {
          return;
        }
        const body = decodeAddress(ctx.body);
        if (
          Option.isNone(body) ||
          !(await ask(policy.mayCreateAccount(body.value.email)))
        ) {
          throw signUpClosed();
        }
      },
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== undefined && mailPaths.has(ctx.path)) {
          if ((await mailFailed.get()).failed) {
            throw mailNotSent();
          }
        }
      }),
    },
    // A mail is sent before the request is answered, so that one that
    // could not be sent is answered as such. Alchemy's default hands
    // Better Auth's background work to the end of the request instead;
    // with no handler, Better Auth waits for it.
    backgroundTasks: { handler: undefined } as unknown as {
      readonly handler: (promise: Promise<unknown>) => void;
    },
  };
};

const make = Effect.gen(function* () {
  const db = yield* ControlDatabaseResource.bind;
  // The notices queue, bound where the Worker is built (`ApiWorker.ts`).
  const notices = yield* Notices;
  // How each account being made was let in, from its `before` hook, which
  // asks, to its `after` hook, which announces it. Keyed by the request's
  // context, the one object Better Auth gives both, and held weakly, so it
  // goes with the request.
  const admissions = new WeakMap<object, SignUpAdmission>();
  const control = Layer.succeed(ControlDatabase, db);
  // Bound where the Worker is built, so the list read from the secret is
  // kept between requests.
  const operatorList = yield* OperatorListSecret.bind;
  // The sender, bound only if the deployment names one.
  const mailer = yield* AccountMailer.bind;
  // A minute between codes, and two seconds between `dh login`'s asks,
  // unless a local stack says less (`SignInWaits.ts`).
  const codeMailInterval = yield* SignInWaits.codeMailInterval;
  const devicePollSeconds = yield* SignInWaits.devicePollSeconds;
  const policy = yield* Effect.provide(
    Effect.gen(function* () {
      return yield* SignInPolicy;
    }),
    SignInPolicy.layer(yield* allowlist).pipe(
      Layer.provide([
        SignUpAllowlistRepositoryD1.layer,
        PeopleRepositoryD1.layer,
        // Invitations are sent only with mail.
        Option.isSome(mailer)
          ? InvitedAddressesD1.layer
          : InvitedAddresses.none,
        Operators.layer.pipe(
          Layer.provide(Layer.succeed(OperatorList, operatorList)),
        ),
      ]),
      Layer.provide(control),
    ),
  );
  // A person's workspaces held to Free's limit on how many they own, with
  // billing on (`PlanLimits.ts`, the API Worker's own rule).
  const limits = PlanLimits.make({
    enabled: yield* BillingSettings.enabled,
    ...(yield* Effect.provide(
      Effect.all({ plans: Plans, sizes: WorkspaceSizes }),
      Layer.mergeAll(
        Plans.layer(yield* BillingSettings.catalog).pipe(
          Layer.provide(WorkspacePlanRepositoryD1.layer),
        ),
        WorkspaceSizesD1.layer,
      ).pipe(Layer.provide(control)),
    )),
  });
  const mail = Option.isSome(mailer)
    ? withMail(
        yield* Effect.provide(
          Effect.gen(function* () {
            return yield* AccountMails;
          }),
          AccountMails.layerWith(codeMailInterval).pipe(
            Layer.provide([
              CodeMailRepositoryD1.layer,
              Layer.succeed(Mailer, mailer.value),
            ]),
            Layer.provide(control),
          ),
        ),
        yield* Effect.provide(
          Effect.gen(function* () {
            return yield* CodeTries;
          }),
          CodeTries.layer.pipe(
            Layer.provide(CodeTryRepositoryD1.layer),
            Layer.provide(control),
          ),
        ),
        policy,
      )
    : undefined;
  // This Worker's own address, which Alchemy binds into it (`Worker.URL`):
  // its custom domain, else `workers.dev`, else the local server. Read
  // once, where the Worker is built; while the stack is planned there is
  // none, and nothing signs anyone in then.
  const self = yield* (yield* Cloudflare.Worker.URL).pipe(
    Effect.provide(RuntimeContext.phantom),
  );
  // Whether passkeys are offered, and bound to what: read here, where the
  // domain and both origins are bound into the Worker.
  const party = yield* RelyingParty.relyingParty;
  const passkeys = Passkeys.plugins(party, { mail: mail !== undefined });

  const auth = yield* BetterAuth({
    basePath,
    // A fixed address, never one inferred from a request: Better Auth
    // trusts its own origin, decides from its scheme whether cookies are
    // `Secure`, and gives `dh login` the API's `/device` from it. Requests
    // the web Worker forwards keep the web origin as their own, which is
    // trusted below by name, and their cookies are set for the host the
    // browser asked.
    baseURL: typeof self === "string" && self !== "" ? self : undefined,
    // Exactly the web Worker's origin and the admin Worker's, as the stack
    // bound them: nothing a request carries can add to either. The relay's
    // upgrade trusts the same ones (`TrustedOrigins.ts`).
    trustedOrigins: [...(yield* trustedOrigins)],
    emailAndPassword: mail?.emailAndPassword ?? { enabled: true },
    disabledPaths: [...invitationPaths, ...(mail?.disabledPaths ?? [])],
    ...(mail === undefined
      ? {}
      : { emailVerification: mail.emailVerification }),
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        await mail?.hooks.before(ctx);
        if (passkeys.length > 0) {
          await Passkeys.before(ctx, { mail: mail !== undefined });
        }
      }),
      ...(mail === undefined ? {} : { after: mail.hooks.after }),
    },
    advanced: {
      // Better Auth compares the database's tables with what it expects
      // before it serves an endpoint, and keeps the answer on the
      // instance. Alchemy makes an instance per request, so the answer is
      // never kept: every request read the whole schema first, a dozen
      // round trips to D1 that came to about 350 ms on `prod`. The tables
      // are migrated when the stack deploys (`CloudflareD1`), from these
      // same options, so the check has nothing to find.
      database: { validateSchema: false },
      // The client's address, for the limits and for the sessions Better
      // Auth records: Cloudflare's own header, which no client can set.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      ...(mail === undefined ? {} : { backgroundTasks: mail.backgroundTasks }),
    },
    // Counted in the control database, so a limit holds across isolates.
    // Each rule names its path; every other path is never counted, so
    // nothing but these writes to the `rateLimit` table.
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: {
        "/sign-in/email": perMinute(5),
        "/sign-up/email": perMinute(3),
        ...(mail === undefined
          ? {}
          : {
              "/email-otp/send-verification-otp": perMinute(3),
              "/email-otp/request-password-reset": perMinute(3),
              "/email-otp/verify-email": perMinute(5),
              "/email-otp/check-verification-otp": perMinute(5),
              "/email-otp/reset-password": perMinute(5),
            }),
        ...(passkeys.length > 0 ? Passkeys.limits(perMinute) : {}),
        "/**": false,
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      // Each day a session is used, its 30 days start again.
      updateAge: 60 * 60 * 24,
    },
    plugins: [
      bearer(),
      organization({
        invitationExpiresIn: Duration.toSeconds(invitationLifetime),
        // One pending invitation per address and workspace, and the plugin
        // replaces none itself: it refuses to make one while another is
        // pending. `Invitations` revokes, by identifier, exactly the ones it
        // checked the caller may replace, then asks for the new one, so an
        // invitation made in between stands (`InvitedMeanwhile`).
        cancelPendingInvitationsOnReInvite: false,
        // The link proves nothing; the code that confirmed the address
        // proves the mailbox.
        requireEmailVerificationOnInvitation: true,
        organizationHooks: {
          // A third Free workspace is refused, as a 403 in the limit's own
          // words; a store that cannot answer is a 503, never a yes.
          beforeCreateOrganization: async ({ user }) => {
            if (!limits.enabled) {
              return;
            }
            const exit = await run(
              limits.workspace(UserId.make(user.id)).pipe(
                Effect.map(() => Option.none<string>()),
                Effect.catchTag("PlanLimitReached", (reached) =>
                  Effect.succeed(Option.some(reached.message)),
                ),
              ),
              "a workspace's plans could not be read",
            );
            if (Exit.isFailure(exit)) {
              throw unavailable(exit.cause);
            }
            if (Option.isSome(exit.value)) {
              throw planLimitReached(exit.value.value);
            }
          },
          afterCreateOrganization: ({ organization, user }) =>
            notify(
              notices,
              Effect.map(
                timeOf(organization.createdAt),
                (at) =>
                  new WorkspaceCreated({
                    workspaceId: organization.id,
                    name: organization.name,
                    slug: organization.slug,
                    creatorId: user.id,
                    creatorEmail: user.email,
                    at,
                  }),
              ),
            ),
        },
      }),
      deviceAuthorization({
        validateClient: (clientId) => clientId === DeviceAuthorization.clientId,
        expiresIn: "10m",
        interval: `${devicePollSeconds}s`,
        // Resolved against the base URL, which ends in `basePath`: a path
        // from the root replaces that, so the address given out is
        // `<origin>/device?user_code=...`, which the API Worker sends on to
        // the dashboard.
        verificationUri: DeviceAuthorization.pagePath,
      }),
      ...passkeys,
      ...(mail?.plugins ?? []),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (user, context) => {
            const admission = await ask(policy.admission(user.email));
            if (Option.isNone(admission)) {
              throw signUpClosed();
            }
            if (context !== null) {
              admissions.set(context, admission.value);
            }
            return { data: user };
          },
          after: (user, context) =>
            notify(
              notices,
              Effect.map(
                timeOf(user.createdAt),
                (at) =>
                  new SignedUp({
                    userId: user.id,
                    email: user.email,
                    name: user.name.trim() === "" ? null : user.name,
                    admission:
                      context === null
                        ? null
                        : (admissions.get(context) ?? null),
                    at,
                  }),
              ),
              // With mail, Better Auth has no handler for background work
              // (`withMail`), and its `runInBackground` would leave the
              // send running after the answer: wait for it instead.
              mail === undefined ? context?.context.runInBackground : undefined,
            ),
        },
      },
      // Every way of signing in makes its session through here: the
      // password, a passkey, a code that confirms an address, and the
      // device flow's token.
      session: {
        create: {
          before: async (session) => {
            if (
              !(await ask(policy.mayStartSession(UserId.make(session.userId))))
            ) {
              throw accountDisabled();
            }
            return { data: session };
          },
        },
      },
    },
  });
  return {
    ...auth,
    /** Whether this deployment sends account mail. */
    mail: mail !== undefined,
    /** Whether a passkey can sign in here. */
    passkeys: RelyingParty.offered(party),
    /** The sender, if the deployment has one, for invitations. */
    mailer,
  };
});

/**
 * The control database as Better Auth is given it: the binding
 * `CloudflareD1` gives, wrapped by `RetryingD1`. Deploy-time migrations are
 * `CloudflareD1`'s own, untouched: they go over D1's HTTP API, not this
 * binding.
 */
const controlDatabase = Layer.effect(
  Database,
  Effect.gen(function* () {
    const d1 = yield* Database;
    return Database.of({
      ...d1,
      runtime: Effect.map(d1.runtime, (binding) =>
        RetryingD1.wrap(binding as runtime.D1Database, {
          unavailable: (error) =>
            new APIError(
              "SERVICE_UNAVAILABLE",
              {
                code: "SERVICE_UNAVAILABLE",
                message: "Sign-in unavailable. Try again.",
                cause: error,
              },
              { "retry-after": "1" },
            ),
        }),
      ),
    });
  }),
).pipe(Layer.provide(CloudflareD1(ControlDatabaseResource.Control)));

export class Auth extends Context.Service<Auth, Effect.Success<typeof make>>()(
  "@durablehooks/api-worker/Auth",
) {
  static readonly layer = Layer.effect(Auth, make).pipe(
    Layer.provide(controlDatabase),
  );
}
