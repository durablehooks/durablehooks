/**
 * Who is looking at the dashboard. It decides what the dashboard shows
 * before anything else does: a stack with sign-in off has no accounts or
 * workspaces to show, and a person who is signed out has only a way in.
 */
import { UiSchema } from "@effect/ui";
import { Person } from "../services/SignIn.ts";

export const Viewer = UiSchema.TaggedEnum({
  /** The stack runs with sign-in off: one machine, its developer. */
  Local: {},
  SignedOut: {},
  SignedIn: { person: Person },
});
export type Viewer = typeof Viewer.Type;
