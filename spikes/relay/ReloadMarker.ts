/**
 * A value the relay object reports in `stats`, so the spike can see which
 * build of its code is running. `run.ts` rewrites this file to make
 * `alchemy dev` reload the stack, then puts it back.
 */
export const codeVersion = "initial";
