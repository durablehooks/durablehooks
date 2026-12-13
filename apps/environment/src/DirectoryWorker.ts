/** The private directory service the host calls. Only the stack loads its D1 implementation. */
import * as Cloudflare from "@alchemy.run/cloudflare";

export class DirectoryWorker extends Cloudflare.Worker<
  DirectoryWorker,
  // Alchemy's spelling for no declared bindings.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  {}
>()("Directory") {}
