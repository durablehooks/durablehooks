/**
 * Whether this deployment offers passkeys, and if so what they are bound
 * to: the one rule, decided here and nowhere else.
 *
 * A passkey is made for a relying party ID, a host name, and works only on
 * pages served from that host or below it. It is fixed for good when the
 * passkey is made: moving to another ID voids every passkey anyone made.
 * So an ID is given only where it will not have to move:
 *
 * - **A deployment with a domain** (`DURABLEHOOKS_DOMAIN`): the site and
 *   the dashboard are served at the domain and the control plane at
 *   `admin.`, so the ID is the domain itself, and one passkey works on
 *   both. Both origins must be `https` and at or below the domain.
 * - **A stack served on `localhost`** (`alchemy dev`, the tests): the ID
 *   is `localhost`, which every local port shares. `127.0.0.1` or any
 *   other address is not a host a passkey can be bound to.
 * - **Anything else**, such as `workers.dev` addresses: no passkeys at
 *   all, so nobody makes one that the move to a domain would void.
 *
 * The origins a passkey may be used from are exactly the web origin and
 * the admin origin the stack bound into the API Worker (`WebOrigin.ts`,
 * `AdminOrigin.ts`), never one read from a request. While the stack is
 * planned neither is known, and the answer is `Planning`: the stack still
 * migrates the table passkeys are kept in then (`Auth.ts`), so the table is
 * there on every deployment, empty where nothing offers passkeys.
 */
import { Config, Effect, Option } from "effect";
import { adminOrigin } from "./AdminOrigin.ts";
import { webOrigin } from "./WebOrigin.ts";

/** What this deployment does about passkeys. */
export type RelyingParty =
  /** Passkeys bound to `id`, usable from exactly `origins`. */
  | {
      readonly _tag: "On";
      readonly id: string;
      readonly origins: readonly [web: string, admin: string];
    }
  /** No passkeys: nothing offers them and nothing serves them. */
  | { readonly _tag: "Off" }
  /** The stack is being planned: the origins are not known yet. */
  | { readonly _tag: "Planning" };

const off: RelyingParty = { _tag: "Off" };

/** The host and scheme of an origin, if it is one. */
const parse = (
  origin: string,
): Option.Option<{ readonly protocol: string; readonly hostname: string }> => {
  try {
    const url = new URL(origin);
    return Option.some({ protocol: url.protocol, hostname: url.hostname });
  } catch {
    return Option.none();
  }
};

/** Whether `hostname` is `domain` or a host below it. */
const within = (hostname: string, domain: string): boolean =>
  hostname === domain || hostname.endsWith(`.${domain}`);

/**
 * The rule, as a pure function of what the stack gave the API Worker: the
 * domain it was deployed with, if any, and the web and admin origins.
 */
export const decide = (input: {
  readonly domain: Option.Option<string>;
  readonly web: Option.Option<string>;
  readonly admin: Option.Option<string>;
}): RelyingParty => {
  if (Option.isNone(input.web) || Option.isNone(input.admin)) {
    return { _tag: "Planning" };
  }
  const origins = [input.web.value, input.admin.value] as const;
  const parsed = Option.all(origins.map(parse));
  if (Option.isNone(parsed)) {
    return off;
  }
  const hosts = parsed.value;
  const domain = Option.map(input.domain, (value) =>
    value.trim().toLowerCase().replace(/\.$/, ""),
  );
  if (
    Option.isSome(domain) &&
    domain.value !== "" &&
    hosts.every(
      (host) =>
        host.protocol === "https:" && within(host.hostname, domain.value),
    )
  ) {
    return { _tag: "On", id: domain.value, origins };
  }
  if (hosts.every((host) => host.hostname === "localhost")) {
    return { _tag: "On", id: "localhost", origins };
  }
  return off;
};

/** The domain the stack was deployed with, as the Workers read it. */
const domain = Config.option(Config.String("DURABLEHOOKS_DOMAIN"));

/**
 * The rule applied to what this Worker was given. Read where the Worker is
 * built, so the domain is bound into it as the stack had it.
 */
export const relyingParty = Effect.gen(function* () {
  return decide({
    domain: yield* domain,
    web: yield* webOrigin,
    admin: yield* adminOrigin,
  });
});

/** Whether a relying party offers passkeys. */
export const offered = (party: RelyingParty): boolean => party._tag === "On";
