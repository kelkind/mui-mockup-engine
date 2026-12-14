import { lstat, readFile } from "node:fs/promises";
import { CommandError } from "./npm.ts";

export async function stat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function readRegular(path: string): Promise<Buffer> {
  if (!(await stat(path))?.isFile()) {
    throw new CommandError(
      "INVALID_WORKSPACE",
      `Expected a regular file at ${path}.`,
    );
  }
  return readFile(path);
}

export function jsonObject(
  bytes: Buffer,
  file: string,
): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(bytes.toString());
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // Report malformed JSON with the same diagnostic as other invalid contents.
  }
  throw new CommandError(
    "INVALID_WORKSPACE",
    `Expected a JSON object in ${file}.`,
  );
}
