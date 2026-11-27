/**
 * A process that ignores SIGINT and SIGTERM, with a child that does too and
 * that sits in a process group of its own, as `alchemy dev`'s sidecar does.
 * Only SIGKILL stops either. The harness test checks that the supervisor
 * gets to it, and to the child.
 */
const ignore = () => undefined;
process.on("SIGINT", ignore);
process.on("SIGTERM", ignore);

if (process.argv[2] === "child") {
  console.log("child waiting");
} else {
  const child = Bun.spawn([process.execPath, import.meta.path, "child"], {
    stdout: "inherit",
    stderr: "inherit",
    detached: true,
  });
  console.log(`parent ${process.pid} child ${child.pid}`);
}
setInterval(ignore, 60_000);
