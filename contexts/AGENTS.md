# Bounded contexts

Keep decisions in the domain. Contexts depend on Effect and the kernel. Use ports for I/O and join contexts in the application that hosts them. See [dependency rules](../docs/architecture.md#dependency-rules) and [signature constraints](../docs/pitfalls.md#signatures-secrets-and-usage). Test pure rules here and storage-backed use cases against SQLite.

### Add a use case

1. Model it in `contexts/<context>/src/domain`, with a test beside it.
2. Add the method to the context's service in `src/application`, and to its
   port if it needs new storage.
3. Implement the port method in `adapters/sqlite`, and test the use case
   there.
4. Expose it: add a method to `EnvironmentRpc` in
   `apps/environment/src/EnvironmentRpc.ts`, implement it in
   `EnvironmentCore.ts`, and add it to `EnvironmentClient.ts`.
5. If clients need it, add an endpoint to `packages/api/src/Api.ts`, handle
   it in `apps/api/src/ApiWorker.ts`, and add a command to `apps/cli`.

### Add something to the config file

The config file is deliberately small. Add to it only what a milestone
needs.

1. Add it to the Schema the file is checked with:
   `contexts/routing/src/domain/RoutingDefinition.ts`.
2. Mirror it in the types people write against: `apps/cli/src/config.ts`.
3. Cover both in `contexts/routing/test` and `apps/cli/test/ConfigFile.test.ts`.
4. Say it in `apps/web/content/docs/config-file.md`.

What a source's `verify` may say is not routing's to know: routing keeps it
as JSON, and its type in `config.ts` is the registry's own
(`Presets.Verify["Encoded"]`). A new preset, mode or setting of a pattern
changes `contexts/signatures` alone (the next two recipes), and the config
file's types follow. A new key beside `verify` is a routing change, as
above.

### Add a provider

A provider whose scheme fits a pattern (an HMAC, a token, basic
authentication) is data:

1. A preset in `contexts/signatures/src/domain/presets/<Provider>.ts`:
   its name, title, pattern and settings, the secret's label, what it
   looks like and where the provider shows it, a hint for any reason it is
   known to cause, and its `example`, the provider's published signed
   request where there is one (where there is none, one computed apart
   from the code under test, with `node:crypto`, and `from` says so). No
   function anywhere in it.
2. Its line in `Presets.ts`'s `presets`. Nothing else names a provider:
   the config file's type, `dh verify --as`, the dashboard's words and the
   object all read the registry.
3. `contexts/signatures/test/Presets.test.ts` verifies every preset's
   example and fails one that holds a function; add the example's own
   check, apart from the code, beside the others in "the examples,
   checked apart from the code".
4. Test events, if it has any: a file in `packages/fixtures/src/providers/`
   and its line in `Fixtures.ts`; then `dh trigger` and **Send test
   event** offer them.
5. Its row in the table under "Providers" in
   `apps/web/content/docs/verifying-signatures.md`, from what the preset
   says, and in `docs/signatures.md`.

`bun test contexts/signatures packages/fixtures apps/cli apps/web` covers
it.

### Add a pattern

A provider no pattern fits (a key pair, as Discord signs; a signature over
the address, as Twilio's) needs a pattern: code, one module.

1. `contexts/signatures/src/domain/patterns/<Name>.ts`, filling
   `Pattern.ts`'s interface and nothing else: `Settings` (a Schema, with a
   filter for settings that must hold together), `key` (refuse a secret
   that makes no key, with `InvalidSecret`, never quoting it), `verify`
   (every step and the verdict, never a failure for a bad request, the
   time read against `at`, which is the arrival), `sign` (`Option.none()`
   where a signature cannot be made again; otherwise a signature per key
   where the scheme carries several), `signsWith` (which keys `sign`
   signs with, which `sign` itself uses, so a hand-out names only the
   secrets that signed), `goesStale` (whether what `sign`
   makes carries a time a receiver checks: only then is a provider's
   signature made fresh at hand-out), `toleranceSeconds` and `requires`
   (what `sign` reads and does not make, which a test event is given).
2. Its line in `Patterns.ts` (`SettingsOf`, `patterns`, `titles`), and
   its form in `Presets.ts` (`{ as: "<name>", ...fields, mode? }`, in
   `Verify` and `resolve`).
3. Tests beside it in `contexts/signatures/test`, with a provider's
   published example.

Nothing else changes: the object, the API, the CLI and the dashboard run
any scheme the same way, and none branches on a pattern or a provider. If
one seems to need to, the interface is missing something. A new reason
for failing is a change to `FailureReason.ts`, its sentence, and every
`switch` on a reason's tag (the dashboard's `domain/Verdict.ts` has one;
the type checker finds the rest).
