/**
 * The control plane's find: one lookup for whatever an operator pastes, so
 * a support ticket's identifier, a sender's ingest URL, a key's hint or a
 * fragment of an address leads straight to the thing, without opening
 * screen after screen.
 *
 * How the text is read is `FindQuery.read`, the one reading the browser
 * shares. An exact identifier answers just that thing (text shaped like a
 * slug that is no environment's is searched for as text); anything else is a
 * search of people by address and workspaces by name, a few of each, and an
 * exact try of the sign-in system's identifiers, which cannot be told from
 * text. A whole API key is never looked up: the answer is no hits, and the
 * text goes no further than the reading.
 *
 * It is a read, so it is not logged, and only an operator can ask it. No
 * span is given the text: it can be a person's address. An environment hit
 * carries what `EnvironmentEntry` allows and nothing more (never the
 * machine, never whose local environment it is), and is made from one.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer, Option, Schema } from "effect";
import type { Environment } from "../domain/Environment.ts";
import { type EnvironmentEntry, entryOf } from "../domain/EnvironmentEntry.ts";
import { EnvironmentSlug } from "../domain/EnvironmentSlug.ts";
import * as FindQuery from "../domain/FindQuery.ts";
import type { Operator } from "../domain/Operator.ts";
import type { Person } from "../domain/Person.ts";
import { UserId } from "../domain/UserId.ts";
import { DisplayName, WorkspaceId } from "../domain/Workspace.ts";
import type { WorkspaceSummary } from "../domain/WorkspaceSummary.ts";
import { ApiKeyRepository } from "./ApiKeyRepository.ts";
import { EnvironmentRepository } from "./EnvironmentRepository.ts";
import { PeopleRepository } from "./PeopleRepository.ts";
import { WorkspaceDirectoryRepository } from "./WorkspaceDirectoryRepository.ts";

/** The most people a search by text answers. */
export const maxPeople = 5;

/** The most workspaces a search by text answers. */
export const maxWorkspaces = 5;

/** The most keys a hint is matched against, and so environments it answers. */
export const maxKeys = 10;

export class PersonHit extends Schema.TaggedClass<PersonHit>()("Person", {
  userId: UserId,
  email: Schema.String,
  name: Schema.String,
}) {}

export class WorkspaceHit extends Schema.TaggedClass<WorkspaceHit>()(
  "Workspace",
  { workspaceId: WorkspaceId, name: Schema.String },
) {}

/**
 * What of an environment the text was: its identifier, its slug, an ingest
 * address with its slug in it, or one of its keys (by identifier or hint).
 */
export const EnvironmentMatch = Schema.Literals([
  "id",
  "slug",
  "ingest-address",
  "key",
]);
export type EnvironmentMatch = typeof EnvironmentMatch.Type;

export class EnvironmentHit extends Schema.TaggedClass<EnvironmentHit>()(
  "Environment",
  {
    environmentId: EnvironmentId,
    slug: EnvironmentSlug,
    name: DisplayName,
    workspaceId: WorkspaceId,
    /** `null` only if the workspace is gone and the environment is not. */
    workspaceName: Schema.NullOr(Schema.String),
    matched: EnvironmentMatch,
  },
) {}

export const FindHit = Schema.Union([PersonHit, WorkspaceHit, EnvironmentHit]);
export type FindHit = typeof FindHit.Type;

export const FindResult = Schema.Struct({
  /** How the text was read: `Secret` for a key's secret, never looked up. */
  reading: FindQuery.Reading,
  /** An exact identifier's thing first, then people, then workspaces. */
  hits: Schema.Array(FindHit),
});
export type FindResult = typeof FindResult.Type;

const personHit = (person: Person) =>
  new PersonHit({ userId: person.id, email: person.email, name: person.name });

const workspaceHit = (workspace: WorkspaceSummary) =>
  new WorkspaceHit({ workspaceId: workspace.id, name: workspace.name });

const environmentHit = (
  entry: EnvironmentEntry,
  workspaceName: string | null,
  matched: EnvironmentMatch,
) =>
  new EnvironmentHit({
    environmentId: entry.id,
    slug: entry.slug,
    name: entry.name,
    workspaceId: entry.workspaceId,
    workspaceName,
    matched,
  });

/** Each thing once, in the order first found. */
const once = <A>(items: ReadonlyArray<A>, key: (item: A) => string) => {
  const seen = new Set<string>();
  return items.filter((item) => {
    const id = key(item);
    if (seen.has(id)) {
      return false;
    }
    seen.add(id);
    return true;
  });
};

export class Find extends Context.Service<
  Find,
  {
    /** What the text names, read as `FindQuery.read` reads it. */
    readonly find: (
      operator: Operator,
      text: string,
    ) => Effect.Effect<FindResult, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/Find") {
  static readonly layer = Layer.effect(
    Find,
    Effect.gen(function* () {
      const people = yield* PeopleRepository;
      const workspaces = yield* WorkspaceDirectoryRepository;
      const environments = yield* EnvironmentRepository;
      const keys = yield* ApiKeyRepository;

      /** Environments as hits, each with its workspace's name. */
      const environmentHits = Effect.fnUntraced(function* (
        found: ReadonlyArray<Environment>,
        matched: EnvironmentMatch,
      ) {
        const entries = found.map(entryOf);
        const names = new Map(
          (yield* workspaces.findMany([
            ...new Set(entries.map((entry) => entry.workspaceId)),
          ])).map((workspace) => [workspace.id, workspace.name] as const),
        );
        return entries.map((entry) =>
          environmentHit(entry, names.get(entry.workspaceId) ?? null, matched),
        );
      });

      const byText = Effect.fnUntraced(function* (text: string) {
        const person = yield* people.find(UserId.make(text));
        const workspace = yield* workspaces.find(WorkspaceId.make(text));
        const byAddress = yield* people.list({
          limit: maxPeople,
          before: undefined,
          emailContains: text,
        });
        const byName = yield* workspaces.list({
          limit: maxWorkspaces,
          before: undefined,
          nameContains: text,
        });
        // The exact one first, and within the limit: it takes a place.
        return [
          ...once([...Option.toArray(person), ...byAddress], (each) =>
            String(each.id),
          )
            .slice(0, maxPeople)
            .map(personHit),
          ...once([...Option.toArray(workspace), ...byName], (each) =>
            String(each.id),
          )
            .slice(0, maxWorkspaces)
            .map(workspaceHit),
        ];
      });

      const lookUp = Effect.fnUntraced(function* (
        query: FindQuery.FindQuery,
      ): Effect.fn.Return<ReadonlyArray<FindHit>, PersistenceError> {
        switch (query._tag) {
          case "Empty":
          case "Secret":
            return [];
          case "EnvironmentId":
            return yield* environmentHits(
              Option.toArray(yield* environments.findById(query.id)),
              "id",
            );
          case "Slug": {
            const hits = yield* environmentHits(
              Option.toArray(yield* environments.findBySlug(query.slug)),
              "slug",
            );
            // A slug is twelve lower-case characters, and so are some
            // names: one that is no environment's is searched for as text.
            return hits.length > 0 ? hits : yield* byText(query.slug);
          }
          case "IngestAddress":
            return yield* environmentHits(
              Option.toArray(yield* environments.findBySlug(query.slug)),
              "ingest-address",
            );
          case "ApiKeyId": {
            const key = yield* keys.findById(query.id);
            return yield* environmentHits(
              yield* environments.findByIds(
                Option.toArray(key).map((each) => each.environmentId),
              ),
              "key",
            );
          }
          case "KeyHint": {
            const matching = yield* keys.findByHint(query.hint, maxKeys);
            return yield* environmentHits(
              yield* environments.findByIds([
                ...new Set(matching.map((each) => each.environmentId)),
              ]),
              "key",
            );
          }
          case "Text":
            return yield* byText(query.text);
        }
      });

      const find = Effect.fn("Find.find")(function* (
        operator: Operator,
        text: string,
      ) {
        yield* Effect.annotateCurrentSpan(
          "durablehooks.operator.user",
          operator.userId,
        );
        const query = FindQuery.read(text);
        // How it was read, never what was read.
        yield* Effect.annotateCurrentSpan(
          "durablehooks.find.reading",
          query._tag,
        );
        return { reading: query._tag, hits: yield* lookUp(query) };
      });

      return Find.of({ find });
    }),
  );
}
