/**
 * Who is asking, by address, for a limit per client: `cf-connecting-ip`,
 * which Cloudflare sets on every request it passes to a Worker, replacing
 * any a client sent (the web and admin Workers pass it on with the rest of
 * the headers). A request without one, or with a loopback address (what
 * the local simulator gives every request), is nobody's to count, so local
 * stacks and the tests are never limited unless they say who they are.
 *
 * The sign-in system's limits (`Auth.ts`) and ours (`ApiWorker.ts`) read
 * the address here, so it is read one way.
 */
import { Option } from "effect";

/** The client's address, if it is one to count. */
export const clientAddress = (
  header: string | null | undefined,
): Option.Option<string> => {
  const address = header?.trim() ?? "";
  return address === "" ||
    address === "::1" ||
    address.startsWith("127.") ||
    address.startsWith("::ffff:127.")
    ? Option.none()
    : Option.some(address);
};
