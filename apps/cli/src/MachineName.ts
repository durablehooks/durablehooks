/**
 * The name `dh listen` gives its machine, for people (docs/relay.md,
 * section 5): `--name`, else `DURABLEHOOKS_MACHINE`, else the computer's
 * name as its owner sees it (on macOS `scutil --get ComputerName`, "Mara's
 * MacBook"), else the hostname without `.local`.
 *
 * It is a label and nothing more: trimmed, cut to the protocol's limit,
 * never compared or trusted. Who is listening is the principal.
 */
import { hostname } from "node:os";
import {
  machineNameMaxLength,
  type MachineName,
} from "@durablehooks/api/Relay";
import { Config, Effect, Option } from "effect";

/** What the name can be taken from, most wanted first. */
export interface Sources {
  readonly flag: Option.Option<string>;
  readonly variable: Option.Option<string>;
  /** The computer's own name, where the system has one (macOS). */
  readonly computerName: Option.Option<string>;
  readonly hostname: string;
}

/** Used when every source is empty. */
export const fallback: MachineName = "a machine";

const usable = (text: string): Option.Option<string> => {
  const trimmed = text.trim();
  return trimmed === "" ? Option.none() : Option.some(trimmed);
};

/**
 * Cuts to the limit, which counts UTF-16 code units as the protocol's check
 * does, without splitting a character in two.
 */
const cut = (text: string): string => {
  const characters = Array.from(text);
  while (characters.join("").length > machineNameMaxLength) characters.pop();
  return characters.join("").trim();
};

export const choose = (sources: Sources): MachineName => {
  const hostname = usable(sources.hostname.replace(/\.local\.?$/i, ""));
  const first = [
    sources.flag,
    sources.variable,
    sources.computerName,
    hostname,
  ].reduce<Option.Option<string>>(
    (found, next) => Option.orElse(found, () => Option.flatMap(next, usable)),
    Option.none(),
  );
  return Option.match(first, {
    onNone: () => fallback,
    // A name cut to the limit by characters may still exceed it in UTF-16
    // code units only for astral characters; those are cut further.
    onSome: (name) => {
      let text = cut(name);
      while (text.length > machineNameMaxLength) text = text.slice(0, -1);
      return text === "" ? fallback : text;
    },
  });
};

/** The computer's name on macOS; `None` anywhere else or if it cannot say. */
const computerName = Effect.sync((): Option.Option<string> => {
  if (process.platform !== "darwin") {
    return Option.none();
  }
  try {
    const answer = Bun.spawnSync(["scutil", "--get", "ComputerName"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    return answer.exitCode === 0
      ? Option.some(answer.stdout.toString())
      : Option.none();
  } catch {
    return Option.none();
  }
});

/** This machine's name, `--name` (given as `flag`) first. */
export const current = Effect.fnUntraced(function* (
  flag: Option.Option<string>,
) {
  return choose({
    flag,
    variable: yield* Config.option(Config.String("DURABLEHOOKS_MACHINE")).pipe(
      Effect.orDie,
    ),
    computerName: Option.isSome(flag) ? Option.none() : yield* computerName,
    hostname: yield* Effect.sync(() => hostname()),
  });
});
