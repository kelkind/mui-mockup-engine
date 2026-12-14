import { open, stat as follow } from "node:fs/promises";
import { join } from "node:path";
import { mockupLimits, parseMockup, SpecError } from "./mockup.ts";
import { CommandError } from "./npm.ts";
import { stat } from "./workspace-files.ts";

export async function boundedJsonText(
  path: string,
  limit: number,
  code: string,
): Promise<string> {
  try {
    if (!(await follow(path)).isFile())
      throw new Error("Expected a regular file.");
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          length,
          buffer.length - length,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > limit)
        throw new SpecError(code, "JSON input exceeds its byte limit.", [
          { path: "/", message: `Maximum size is ${limit} bytes.` },
        ]);
      try {
        return new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(buffer.subarray(0, length));
      } catch {
        throw new SpecError(code, "Invalid JSON input.", [
          { path: "/", message: "Expected UTF-8 JSON." },
        ]);
      }
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError(
      "SPEC_ENVIRONMENT",
      `Cannot read JSON input ${path}.`,
      String(error),
    );
  }
}

export async function readDocument(path: string) {
  const text = await boundedJsonText(
    path,
    mockupLimits.bytes,
    "SPEC_STRUCTURE",
  );
  return { text, document: parseMockup(text) };
}

export async function acceptedPath(workspace: string) {
  const directory = join(workspace, "spec");
  const destination = join(directory, "mockup.json");
  const dir = await stat(directory);
  if (dir && !dir.isDirectory())
    throw new CommandError(
      "SPEC_ENVIRONMENT",
      "Workspace spec must be a real directory.",
    );
  const file = await stat(destination);
  if (file && !file.isFile())
    throw new CommandError(
      "SPEC_ENVIRONMENT",
      "Workspace spec/mockup.json must be a regular file.",
    );
  return file ? destination : undefined;
}

export type StoredDocument = Awaited<ReturnType<typeof readDocument>>;
