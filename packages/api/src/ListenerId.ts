/**
 * Where `ListenerId` used to live, kept while `dh` still imports it from
 * here. It is the delivery context's now
 * (`@durablehooks/delivery/domain/ListenerId`); import it from there.
 */
export { generate, ListenerId } from "@durablehooks/delivery/domain/ListenerId";
