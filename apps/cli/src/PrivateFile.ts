/** Publish complete files from a sibling so readers never see half a key,
 * fixture or delivery. A hard link reserves a new name without replacing it. */
import { randomUUID } from "node:crypto";
import { link, rename, rm, writeFile } from "node:fs/promises";

export const hasCode = (error: unknown, code: string) =>
  error instanceof Error && "code" in error && error.code === code;

const publish = async (file: string, content: string, replace: boolean) => {
  const next = file + "." + randomUUID();
  try {
    await writeFile(next, content, { mode: 0o600, flag: "wx" });
    if (replace) await rename(next, file);
    else await link(next, file);
  } finally {
    await rm(next, { force: true });
  }
};

export const create = (file: string, content: string) =>
  publish(file, content, false);
export const replaceJson = (file: string, value: unknown) =>
  publish(file, JSON.stringify(value), true);
