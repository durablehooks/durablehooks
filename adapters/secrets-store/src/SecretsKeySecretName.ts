/**
 * Where the key that environments' secrets are encrypted with is kept in
 * the account: the secret's name, in the same store as the operators' list
 * (`OperatorListSecretName.storeName`). Two stacks name it, and must name
 * the same: the bootstrap stack (`bootstrap/`), which makes it, and the
 * Durablehooks stack, whose environment Worker looks it up and reads it
 * (`SecretsKeySecret`). A module of its own, with nothing else in it, so
 * the bootstrap can take the name without declaring the Worker's binding.
 */

/**
 * The secret's name in the store, and the name the environment Worker has
 * it bound under: Alchemy binds a secret it looked up under the name it was
 * looked up by, so the two are one name on every stage.
 */
export const secretName = "DURABLEHOOKS_SECRETS_KEY";

/** How many random bytes the key is: AES-256's key length. */
export const keyBytes = 32;
