/**
 * Free ports, and whether a port is closed again.
 *
 * A free port is found by letting the system pick one and letting it go, so
 * another process can take it before the stack binds it. That window is
 * short, ports handed out in this run are never handed out twice, and a
 * stack that ends up elsewhere is detected and restarted on new ports.
 */
import { Effect } from "effect";

const handedOut = new Set<number>();

/** A port nothing listens on now, and that this run has not used before. */
export const free = Effect.sync(() => {
  for (;;) {
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data: () => undefined },
    });
    const port = listener.port;
    listener.stop(true);
    if (!handedOut.has(port)) {
      handedOut.add(port);
      return port;
    }
  }
});

const accepts = (hostname: string, port: number) =>
  Effect.callback<boolean>((resume) => {
    Bun.connect({
      hostname,
      port,
      socket: {
        open: (socket) => {
          socket.end();
          resume(Effect.succeed(true));
        },
        data: () => undefined,
        connectError: () => resume(Effect.succeed(false)),
      },
    }).catch(() => resume(Effect.succeed(false)));
  });

/** `true` when nothing accepts a connection on the port, over IPv4 or IPv6. */
export const isClosed = (port: number) =>
  Effect.map(
    Effect.all([accepts("127.0.0.1", port), accepts("::1", port)], {
      concurrency: 2,
    }),
    (open) => !open.includes(true),
  );
