/**
 * Opens an address in the person's browser, with what each system has for
 * it. Not opening is never an error: `dh login` has already printed the
 * address to open by hand, which is all a machine without a browser can do.
 */
import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const command = (url: string) => {
  switch (process.platform) {
    case "darwin":
      return ChildProcess.make("open", [url]);
    case "win32":
      // `start` is built into the shell. Its first quoted word is a title.
      return ChildProcess.make("cmd", ["/c", "start", "", url]);
    default:
      return ChildProcess.make("xdg-open", [url]);
  }
};

/** `true` if the browser was asked to open the address. */
export const open = Effect.fn("Browser.open")(function* (url: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner.exitCode(command(url)).pipe(
    Effect.timeout("5 seconds"),
    Effect.map((code) => code === 0),
    Effect.catch(() => Effect.succeed(false)),
  );
});
