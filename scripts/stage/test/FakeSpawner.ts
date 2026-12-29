/** A spawner that runs nothing: it records commands and answers them. */
import { Effect, Layer, Redacted, Sink, Stream } from "effect";
import { type ChildProcess, ChildProcessSpawner } from "effect/process";

export interface Reply {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
}

interface Spawned {
  readonly command: string;
  readonly options: ChildProcess.CommandOptions;
}

/** Answers every command with `reply`, and keeps what was spawned. */
export const fakeSpawner = (reply: Reply) => {
  const spawned: Array<Spawned> = [];
  const bytes = (text = "") => Stream.make(new TextEncoder().encode(text));
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      if (command._tag !== "StandardCommand") {
        throw new Error("expected a single command");
      }
      const args = command.args.map((arg) =>
        Redacted.isRedacted(arg) ? Redacted.value(arg) : arg,
      );
      spawned.push({
        command: [command.command, ...args].join(" "),
        options: command.options,
      });
      const code = ChildProcessSpawner.ExitCode(reply.exitCode ?? 0);
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(code),
        exitStatus: Effect.succeed({ _tag: "Exited", code }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: bytes(reply.stdout),
        stderr: bytes(reply.stderr),
        all: Stream.concat(bytes(reply.stdout), bytes(reply.stderr)),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      });
    }),
  );
  return {
    spawned,
    layer: Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
  };
};
