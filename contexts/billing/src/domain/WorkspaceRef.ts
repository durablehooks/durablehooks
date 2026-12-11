/**
 * A workspace as this context knows it: the sign-in system's organization
 * identifier, as text. Tenancy's `WorkspaceId` is not this context's to
 * import (contexts never import each other), so whoever joins them passes
 * the text across, as the usage context does with its own.
 */
import { Schema } from "effect";

export const WorkspaceRef = Schema.NonEmptyString;
export type WorkspaceRef = typeof WorkspaceRef.Type;
