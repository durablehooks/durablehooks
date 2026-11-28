/**
 * The pieces `run.ts` drives the spike with, each a scoped resource:
 *
 * - `Recorder`: a list of what happened, with a way to wait for an entry
 *   that matches, so no scenario sleeps to see whether something arrived.
 * - `DevStack`: `alchemy dev spikes/relay/alchemy.run.ts` as a child
 *   process on its own stage and ports, ready once it prints `Done` and the
 *   edge Worker answers. Stopping it stops its whole process tree (the
 *   sidecar that runs workerd is in a process group of its own, so a signal
 *   to the group is not enough) and nothing else.
 * - `App`: a local HTTP server standing in for the developer's app.
 * - `Proxy`: a TCP proxy between the listener and the edge Worker, which a
 *   scenario can sever (close every connection at once, no WebSocket close)
 *   or blackhole (stop forwarding and keep the connections open).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { Clock, Duration, Effect, Schedule, Schema, Scope } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

export const root = new URL("../..", import.meta.url).pathname;

const now = () => Effect.runSync(Clock.currentTimeMillis);

export class WaitTimedOut extends Schema.TaggedError<WaitTimedOut>()(
  "WaitTimedOut",
  { waitingFor: Schema.String, afterMillis: Schema.Number },
) {}

// ---------------------------------------------------------------------------

export interface Recorder<T> {
  readonly items: Array<T & { readonly at: number }>;
  readonly push: (item: T) => void;
  /** The first entry at or after `from` that matches, waiting for it. */
  readonly waitFor: <S extends T>(
    description: string,
    predicate: (item: T) => item is S,
    options: { readonly from?: number; readonly timeoutMillis: number },
  ) => Effect.Effect<
    S & { readonly at: number; readonly index: number },
    WaitTimedOut
  >;
  /** Same, with a predicate that narrows nothing. */
  readonly waitUntil: (
    description: string,
    predicate: (item: T) => boolean,
    options: { readonly from?: number; readonly timeoutMillis: number },
  ) => Effect.Effect<
    T & { readonly at: number; readonly index: number },
    WaitTimedOut
  >;
}

export const makeRecorder = <T extends object>(
  stamp: () => number = now,
): Recorder<T> => {
  const items: Array<T & { readonly at: number }> = [];
  const waiters = new Set<() => void>();
  const find = (predicate: (item: T) => boolean, from: number) => {
    for (let index = from; index < items.length; index++) {
      const item = items[index]!;
      if (predicate(item)) return { ...item, index };
    }
    return undefined;
  };
  const waitUntil: Recorder<T>["waitUntil"] = (
    description,
    predicate,
    { from = 0, timeoutMillis },
  ) =>
    Effect.callback<T & { readonly at: number; readonly index: number }>(
      (resume) => {
        const check = () => {
          const found = find(predicate, from);
          if (found === undefined) return;
          waiters.delete(check);
          resume(Effect.succeed(found));
        };
        waiters.add(check);
        check();
        return Effect.sync(() => waiters.delete(check));
      },
    ).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutMillis),
        orElse: () =>
          Effect.fail(
            new WaitTimedOut({
              waitingFor: description,
              afterMillis: timeoutMillis,
            }),
          ),
      }),
    );
  return {
    items,
    push: (item) => {
      items.push({ ...item, at: stamp() });
      for (const waiter of [...waiters]) waiter();
    },
    waitUntil,
    waitFor: (description, predicate, options) =>
      waitUntil(description, predicate, options) as never,
  };
};

// ---------------------------------------------------------------------------

/** A TCP port nobody is listening on right now. */
export const freePort = Effect.callback<number>((resume) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port =
      typeof address === "object" && address !== null ? address.port : 0;
    server.close(() => resume(Effect.succeed(port)));
  });
});

/** Whether something is listening on the port. */
export const listening = (port: number) =>
  Effect.callback<boolean>((resume) => {
    const server = createServer();
    server.once("error", () => resume(Effect.succeed(true)));
    server.listen(port, "127.0.0.1", () =>
      server.close(() => resume(Effect.succeed(false))),
    );
  });

// ---------------------------------------------------------------------------

/** Every process below `pid`, and `pid`, from the process table. */
const processTree = (pid: number): ReadonlyArray<number> => {
  const table = spawnSync("ps", ["-A", "-o", "pid=,ppid="], {
    encoding: "utf8",
  }).stdout;
  const children = new Map<number, Array<number>>();
  for (const line of table.split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (child === undefined || parent === undefined || Number.isNaN(child)) {
      continue;
    }
    children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const found: Array<number> = [];
  const visit = (at: number) => {
    found.push(at);
    for (const child of children.get(at) ?? []) visit(child);
  };
  visit(pid);
  return found;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export class StackNotReady extends Schema.TaggedError<StackNotReady>()(
  "StackNotReady",
  { message: Schema.String },
) {}

export interface DevStack {
  readonly stage: string;
  readonly edgeUrl: string;
  readonly lines: Recorder<{ readonly line: string }>;
  /** The processes this stack started, for the report. */
  readonly pids: () => ReadonlyArray<number>;
  readonly stop: Effect.Effect<{
    readonly millis: number;
    readonly killed: number;
  }>;
}

export const startDevStack = (options: {
  readonly stage: string;
  readonly edgePort: number;
  readonly hostPort: number;
}): Effect.Effect<DevStack, StackNotReady, Scope.Scope> =>
  Effect.gen(function* () {
    const lines = makeRecorder<{ readonly line: string }>();
    const child = Bun.spawn(
      [
        process.execPath,
        "alchemy",
        "dev",
        "spikes/relay/alchemy.run.ts",
        "--stage",
        options.stage,
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          RELAY_SPIKE_EDGE_PORT: String(options.edgePort),
          RELAY_SPIKE_HOST_PORT: String(options.hostPort),
          // No colours, so lines match plainly.
          NO_COLOR: "1",
          FORCE_COLOR: "0",
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    let known = new Set<number>([child.pid]);
    const pump = async (stream: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder();
      let buffered = "";
      for await (const chunk of stream) {
        buffered += decoder.decode(chunk, { stream: true });
        const parts = buffered.split("\n");
        buffered = parts.pop() ?? "";
        for (const line of parts) lines.push({ line });
      }
    };
    void pump(child.stdout);
    void pump(child.stderr);

    const remember = () => {
      known = new Set([...known, ...processTree(child.pid)]);
      return [...known];
    };

    let stopped = false;
    const stop = Effect.gen(function* () {
      if (stopped) return { millis: 0, killed: 0 };
      stopped = true;
      const started = yield* Clock.currentTimeMillis;
      const tree = remember();
      // As Ctrl-C would: the dev process first, then whatever is left of its
      // tree, never anything outside it.
      for (const pid of tree) {
        try {
          process.kill(pid, "SIGINT");
        } catch {
          // already gone
        }
      }
      const gone = yield* Effect.sync(() =>
        tree.every((pid) => !alive(pid)),
      ).pipe(
        Effect.repeat({
          until: (done) => done,
          schedule: Schedule.spaced("200 millis"),
          times: 100,
        }),
      );
      let killed = 0;
      if (!gone) {
        for (const pid of tree.filter(alive)) {
          killed++;
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // already gone
          }
        }
      }
      return { millis: (yield* Clock.currentTimeMillis) - started, killed };
    });
    yield* Effect.addFinalizer(() => stop);

    const done = yield* lines
      .waitUntil(
        "alchemy dev to print Done",
        ({ line }) => /Done: \d+ succeeded|run failed/.test(line),
        { timeoutMillis: 180_000 },
      )
      .pipe(
        Effect.mapError(
          () =>
            new StackNotReady({
              message: `no Done line. Last output:\n${lines.items
                .slice(-30)
                .map((item) => item.line)
                .join("\n")}`,
            }),
        ),
      );
    if (!/Done: \d+ succeeded/.test(done.line)) {
      return yield* new StackNotReady({
        message: `alchemy dev said: ${done.line}\n${lines.items
          .slice(-30)
          .map((item) => item.line)
          .join("\n")}`,
      });
    }
    remember();
    const edgeUrl = `http://localhost:${options.edgePort}`;
    yield* HttpClient.get(edgeUrl).pipe(
      Effect.flatMap((response) =>
        response.status === 200 ? Effect.void : Effect.fail(response.status),
      ),
      Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 100 }),
      Effect.provide(FetchHttpClient.layer),
      Effect.mapError(
        () => new StackNotReady({ message: `${edgeUrl} never answered 200` }),
      ),
    );
    return {
      stage: options.stage,
      edgeUrl,
      lines,
      pids: remember,
      stop,
    } satisfies DevStack;
  });

// ---------------------------------------------------------------------------

export interface AppRequest {
  readonly phase: "start" | "end";
  readonly path: string;
  readonly deliveryId: string | null;
  readonly bodyBytes: number;
  readonly bodySha256: string;
  readonly status: number;
}

export const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * The developer's app: `/ok` answers 200, `/fail` 500, `/slow?ms=` 200
 * after a while. It records the start and end of every request.
 */
export const startApp = Effect.acquireRelease(
  Effect.sync(() => {
    const requests = makeRecorder<AppRequest>();
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      maxRequestBodySize: 64 * 1024 * 1024,
      async fetch(request) {
        const url = new URL(request.url);
        const body = new Uint8Array(await request.arrayBuffer());
        const status = url.pathname.startsWith("/fail") ? 500 : 200;
        const seen = {
          path: `${url.pathname}${url.search}`,
          deliveryId: request.headers.get("x-durablehooks-delivery-id"),
          bodyBytes: body.byteLength,
          bodySha256: sha256(body),
          status,
        };
        requests.push({ phase: "start", ...seen });
        if (url.pathname.startsWith("/slow")) {
          const ms = Number(url.searchParams.get("ms") ?? "3000");
          // The app is slow on purpose: this is the delay under test.
          await Bun.sleep(ms);
        }
        requests.push({ phase: "end", ...seen });
        return new Response(status === 200 ? "ok" : "broken", { status });
      },
    });
    return {
      url: `http://127.0.0.1:${server.port}`,
      requests,
      server,
    };
  }),
  ({ server }) => Effect.promise(() => server.stop(true)),
);

// ---------------------------------------------------------------------------

export interface Proxy {
  readonly port: number;
  readonly connections: () => number;
  /** Closes every connection at once, both ways, with no WebSocket close. */
  readonly sever: () => number;
  /** Stops forwarding on the current connections and keeps them open. */
  readonly blackhole: () => number;
}

interface Pair {
  client: Bun.Socket<{ pair: Pair }>;
  upstream: Bun.Socket<undefined> | undefined;
  pendingUp: Array<Uint8Array>;
  holed: boolean;
}

export const startProxy = (target: number) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const pairs = new Set<Pair>();
      const listener = Bun.listen<{ pair: Pair }>({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open(client) {
            const pair: Pair = {
              client,
              upstream: undefined,
              pendingUp: [],
              holed: false,
            };
            client.data = { pair };
            pairs.add(pair);
            void Bun.connect({
              hostname: "127.0.0.1",
              port: target,
              socket: {
                open(upstream) {
                  pair.upstream = upstream;
                  for (const chunk of pair.pendingUp) upstream.write(chunk);
                  pair.pendingUp = [];
                },
                data(_upstream, chunk) {
                  if (!pair.holed) pair.client.write(chunk);
                },
                close() {
                  if (!pair.holed) pair.client.end();
                  pairs.delete(pair);
                },
                error() {
                  pair.client.terminate();
                },
              },
            });
          },
          data(client, chunk) {
            const pair = client.data.pair;
            if (pair.holed) return;
            if (pair.upstream === undefined)
              pair.pendingUp.push(new Uint8Array(chunk));
            else pair.upstream.write(chunk);
          },
          close(client) {
            const pair = client.data.pair;
            if (!pair.holed) pair.upstream?.end();
            pairs.delete(pair);
          },
        },
      });
      const proxy: Proxy & { listener: typeof listener; pairs: Set<Pair> } = {
        port: listener.port,
        listener,
        pairs,
        connections: () => [...pairs].filter((pair) => !pair.holed).length,
        sever: () => {
          const open = [...pairs].filter((pair) => !pair.holed);
          for (const pair of open) {
            pair.client.terminate();
            pair.upstream?.terminate();
            pairs.delete(pair);
          }
          return open.length;
        },
        blackhole: () => {
          const open = [...pairs].filter((pair) => !pair.holed);
          for (const pair of open) pair.holed = true;
          return open.length;
        },
      };
      return proxy;
    }),
    (proxy) =>
      Effect.sync(() => {
        for (const pair of proxy.pairs) {
          pair.client.terminate();
          pair.upstream?.terminate();
        }
        proxy.listener.stop(true);
      }),
  );
