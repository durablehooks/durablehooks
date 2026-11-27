/**
 * The shape of an ingest URL: `/in/<address>` followed by any path.
 *
 * The address says which environment a webhook is for. What it may be
 * depends on how the stack runs, so this only splits the URL: see
 * `IngestAddress` for what an address names. Whatever follows it is the
 * sender's own path and is stored with the request.
 */
import { Option } from "effect";

export interface IngestRoute {
  /** The first segment after `/in/`. Never empty. */
  readonly address: string;
  /** The rest of the path, starting with "/". "/" when there is none. */
  readonly path: string;
}

const pattern = /^\/in\/([^/]+)(\/.*)?$/;

/** `None` when the path is not an ingest URL. */
export const parse = (pathname: string): Option.Option<IngestRoute> => {
  const match = pattern.exec(pathname);
  const address = match?.[1];
  if (match === null || address === undefined) {
    return Option.none();
  }
  return Option.some({ address, path: match[2] ?? "/" });
};

/** The ingest path for an address: what a sender is given to post to. */
export const pathFor = (address: string): string => `/in/${address}`;
