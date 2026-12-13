/**
 * Whether sign-up is open to anyone: `DURABLEHOOKS_SIGNUP_OPEN`, a
 * deployment's setting, never a switch in the control plane, so opening
 * sign-up is a deploy and closing it again is one too. Closed unless set.
 *
 * Open, an address nothing else lets in may sign up as well
 * (`SignInPolicy`, `open`). It changes nothing else: an operator is still
 * only an address on the operators' list, a disabled account is still
 * refused a session, every limit still holds, and with mail an address is
 * still confirmed by code before its account has one. The API Worker
 * refuses to open it on a deployment that sends no mail (`OpenSignUp.ts`
 * there), where nothing would prove an address belongs to whoever gave it.
 *
 * Only `true` opens it and only `false` says closed, after surrounding
 * space is trimmed. Unset or empty is closed: GitHub passes a variable that
 * does not exist as an empty string. Anything else (`TRUE`, `1`, `yes`)
 * fails to decode and stops the deploy, rather than be guessed at either
 * way.
 */
import { Config, Schema, SchemaTransformation } from "effect";

/** The name the setting is read under. */
export const settingName = "DURABLEHOOKS_SIGNUP_OPEN";

/** The setting as configuration writes it: `true`, `false` or nothing. */
export const SignUpOpen = Schema.Trim.pipe(
  Schema.decodeTo(Schema.Literals(["true", "false", ""])),
  Schema.decodeTo(
    Schema.Boolean,
    SchemaTransformation.transform<boolean, "true" | "false" | "">({
      decode: (text) => text === "true",
      encode: (open) => (open ? "true" : "false"),
    }),
  ),
);

/** Whether this deployment's sign-up is open: closed unless set to `true`. */
export const config: Config.Config<boolean> = Config.schema(
  SignUpOpen,
  settingName,
).pipe(Config.withDefault(false));
