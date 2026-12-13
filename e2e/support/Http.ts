/**
 * Plain HTTP, for what a journey checks below the CLI: an endpoint's status
 * and headers, a request with a made-up credential, an address nothing
 * serves.
 *
 * It answers whatever came back, any status, and dies only when nothing
 * answered at all: a journey that expects an answer has failed then.
 */
import { connect } from "node:net";
import { Effect } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpMethod,
} from "effect/http";

export interface Response {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
}

export interface Options {
  readonly headers?: Readonly<Record<string, string>>;
  /** Sent as `Authorization: Bearer <token>`. */
  readonly token?: string;
  /** A JSON body. */
  readonly json?: unknown;
  /** A plain text body, sent as `text/plain`. */
  readonly text?: string;
}

export const send = (
  method: HttpMethod.HttpMethod,
  url: string,
  options: Options = {},
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    let request = HttpClientRequest.make(method)(url).pipe(
      HttpClientRequest.setHeaders(options.headers ?? {}),
    );
    if (options.token !== undefined) {
      request = HttpClientRequest.bearerToken(request, options.token);
    }
    if (options.json !== undefined) {
      request = HttpClientRequest.bodyJsonUnsafe(request, options.json);
    }
    if (options.text !== undefined) {
      request = HttpClientRequest.bodyText(request, options.text, "text/plain");
    }
    const response = yield* HttpClient.execute(request);
    return {
      status: response.status,
      headers: response.headers,
      text: yield* response.text,
    } satisfies Response;
  }).pipe(
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provide(FetchHttpClient.layer),
    Effect.orDie,
  );

/**
 * A POST written to a socket by hand, for the framing `fetch` will not do:
 *
 * - `declared`: the head only, declaring a body of `body`'s length that is
 *   never sent. A server that refuses a body by its declared length answers
 *   at once. (Sent whole with `fetch`, the answer can be lost: the server
 *   closes with the body unread, the connection is reset, and Bun reports
 *   only a broken connection.)
 * - `chunked`: the whole body, with no declared length, so the server must
 *   read all of it to know its size.
 */
export const postRaw = (
  url: string,
  options: {
    readonly headers?: Readonly<Record<string, string>>;
    readonly body: Uint8Array;
    readonly framing: "declared" | "chunked";
  },
): Effect.Effect<{ readonly status: number; readonly text: string }> =>
  Effect.callback((resume) => {
    const target = new URL(url);
    const chunks: Array<Buffer> = [];
    const socket = connect(Number(target.port), target.hostname);
    const framing =
      options.framing === "declared"
        ? `content-length: ${options.body.byteLength}`
        : "transfer-encoding: chunked";
    const head = [
      `POST ${target.pathname}${target.search} HTTP/1.1`,
      `host: ${target.host}`,
      framing,
      "connection: close",
      ...Object.entries(options.headers ?? {}).map(
        ([name, value]) => `${name}: ${value}`,
      ),
      "",
      "",
    ].join("\r\n");
    socket.on("data", (chunk) =>
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk),
    );
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0);
      resume(Effect.succeed({ status, text: text.split("\r\n\r\n")[1] ?? "" }));
    });
    socket.write(head);
    if (options.framing === "chunked") {
      socket.write(`${options.body.byteLength.toString(16)}\r\n`);
      socket.write(options.body);
      socket.write("\r\n0\r\n\r\n");
    }
    return Effect.sync(() => socket.destroy());
  });

/** The body as JSON, or `undefined` when it is not JSON. */
export const json = (response: Response): unknown => {
  try {
    return JSON.parse(response.text);
  } catch {
    return undefined;
  }
};
