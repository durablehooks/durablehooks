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
/** People's accounts, their workspaces and their sessions. */
export const PeopleTag = Query.Tag("people");
/** Workspaces, their environments, and an environment's state and keys. */
export const DirectoryTag = Query.Tag("directory");
