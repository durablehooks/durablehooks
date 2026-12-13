/** Preview only names, origins and changed fields. URLs can carry credentials in paths. */
import { createHash } from "node:crypto";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as NextCommand from "./NextCommand.ts";
import { Option, Schema } from "effect";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { verifiesIn, verifyWords } from "./SourcesFormat.ts";

export const Plan = Schema.Struct({
  api: Schema.String,
  environmentId: EnvironmentId,
  version: Schema.Int,
  force: Schema.Boolean,
  changes: Schema.Array(Schema.String),
  missingSecrets: Schema.Array(Schema.String),
  confirm: Schema.String,
});
const rows = (definition: RoutingDefinition) => {
  const result = new Map<string, { detail: string; value: string }>();
  for (const [name, destination] of Object.entries(definition.destinations)) {
    result.set("destination " + name, {
      detail:
        new URL(destination.url).origin +
        " " +
        (destination.via ?? "dispatch") +
        " " +
        (destination.events ?? []).join(", ") +
        (destination.retries === undefined
          ? ""
          : " retries=" + destination.retries) +
        (destination.timeoutSeconds === undefined
          ? ""
          : " timeout=" + destination.timeoutSeconds + "s"),
      value: JSON.stringify(destination),
    });
  }
  const checks = verifiesIn(definition);
  for (const name of definition.sourceNames) {
    const check = checks.get(name);
    result.set("source " + name, {
      detail: check
        ? verifyWords(check) + " (" + check.mode + ")"
        : "no verification",
      value: JSON.stringify(definition.sources?.[name]),
    });
  }
  for (const { source, destination } of definition.connections)
    result.set("connection " + source + " → " + destination, {
      detail: "",
      value: "",
    });
  return result;
};
export const plan = (
  api: string,
  environmentId: EnvironmentId,
  current: AppliedRouting,
  next: RoutingDefinition,
  force: boolean,
  secrets: ReadonlySet<string>,
) => {
  const before = rows(current.definition);
  const after = rows(next);
  const changes: string[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const from = before.get(key);
    const to = after.get(key);
    if (from?.value === to?.value) continue;
    if (from) changes.push(("- " + key + " " + from.detail).trim());
    if (to) changes.push(("+ " + key + " " + to.detail).trim());
  }
  const missingSecrets = [...verifiesIn(next).keys()].filter(
    (name) => !secrets.has(name),
  );
  const version = current.version;
  const confirm = createHash("sha256")
    .update(
      JSON.stringify([
        api,
        environmentId,
        version,
        current.definition,
        next,
        force,
        missingSecrets,
      ]),
    )
    .digest("hex")
    .slice(0, 20);
  return {
    api,
    environmentId,
    version,
    force,
    changes,
    missingSecrets,
    confirm,
  };
};
export const describe = (p: typeof Plan.Type) => {
  const next = NextCommand.forEnvironment(p.environmentId, {
    local: false,
    apiUrl: Option.some(p.api),
  });
  return [
    p.api + " · " + p.environmentId + " · routing v" + p.version,
    ...(p.force
      ? ["FORCE removes dashboard additions omitted from this file."]
      : []),
    ...(p.changes.length ? p.changes : ["No routing changes."]),
    "Destination paths and verification details hidden. Review the local file. No secrets copied.",
    ...p.missingSecrets.map(
      (name) =>
        "Missing secret: " +
        (next.setSecret(name) ?? name + ". " + next.manual),
    ),
    ...(p.missingSecrets.length
      ? ["Set secrets on this target and preview again."]
      : [
          "Repeat with the same target and flags, replacing --preview with --confirm " +
            p.confirm,
        ]),
  ].join("\n");
};
