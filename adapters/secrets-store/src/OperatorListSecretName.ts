/**
 * Where the operators' list is kept in the account: the secret's name, and
 * the store it is in. Two stacks name them, and must name the same: the
 * bootstrap stack (`bootstrap/`), which writes the secret, and the
 * Durablehooks stack, whose Workers look it up and read it
 * (`OperatorListSecret`). A module of its own, with nothing else in it, so
 * the bootstrap can take the names without declaring the Workers' binding.
 */

/**
 * The secret's name in the store, and the name each Worker has it bound
 * under: Alchemy binds a secret it looked up under the name it was looked
 * up by, so the two are one name on every stage.
 */
export const secretName = "DURABLEHOOKS_OPERATORS";

/**
 * The name Cloudflare gives an account's store, the one Alchemy's state
 * store makes when the account has none. An account has one.
 */
export const storeName = "default_secrets_store";
