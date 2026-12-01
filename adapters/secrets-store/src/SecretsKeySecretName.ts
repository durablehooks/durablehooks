/**
 * Where each version of the key that environments' secrets are encrypted
 * with is kept in the account: the secret's name, in the same store as the
 * operators' list (`OperatorListSecretName.storeName`). Two stacks name
 * them, and must name the same: the bootstrap stack (`bootstrap/`), which
 * makes them, and the Durablehooks stack, whose environment Worker looks
 * them up and reads them (`SecretsKeySecret`). A module of its own, with
 * nothing else in it, so the bootstrap can take the names without
 * declaring the Worker's bindings.
 */

/**
 * A version's secret name in the store, and the name the environment
 * Worker has it bound under: Alchemy binds a secret it looked up under the
 * name it was looked up by, so the two are one name on every stage.
 *
 * Version 1 is `DURABLEHOOKS_SECRETS_KEY`, the name it had before the key
 * had versions; every later one carries its number
 * (`DURABLEHOOKS_SECRETS_KEY_2`). A local stack reads a variable of the
 * same name for the value it makes the secret with.
 */
export const secretNameOf = (version: number): string =>
  version === 1
    ? "DURABLEHOOKS_SECRETS_KEY"
    : `DURABLEHOOKS_SECRETS_KEY_${version}`;

/** How many random bytes a key is: AES-256's key length. */
export const keyBytes = 32;
