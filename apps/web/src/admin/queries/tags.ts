/**
 * The tags a write invalidates. A query carries the tag of what it reads,
 * and a command that changes that names the tag, so every screen showing it
 * reads it again. Every change an operator makes is written to the log, so
 * every command that changes something names `LogTag` too.
 */
import { Query } from "@effect/ui";

/** Who is signed in. */
export const SessionTag = Query.Tag("session");
/** The operator log. */
export const LogTag = Query.Tag("log");
/** The addresses that may sign up. */
export const AllowlistTag = Query.Tag("allowlist");
/** Who the operators are: the deployment's list, read as the service reads it. */
export const OperatorsTag = Query.Tag("operators");
/** People's accounts, their workspaces and their sessions. */
export const PeopleTag = Query.Tag("people");
/** Workspaces, their environments, and an environment's state and keys. */
export const DirectoryTag = Query.Tag("directory");
/** The canary's report and its events, read from the canary each time. */
export const CanaryTag = Query.Tag("canary");
/**
 * What environments counted, from the usage ledger. Nothing an operator
 * does writes it; usage queries read it again on their own, every minute.
 */
export const UsageTag = Query.Tag("usage");
/**
 * The secrets key's versions the service runs with. Only a deploy changes
 * them, so nothing an operator does here invalidates it but asking again.
 */
export const SecretsKeyTag = Query.Tag("secrets-key");
/**
 * The Slack app notices are posted as, the channels it can see, and the
 * channels chosen. Choosing channels invalidates it; Slack itself changes
 * (a channel made, the app invited) only when asked again.
 */
export const SlackSettingsTag = Query.Tag("slack-settings");
