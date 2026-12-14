import {
  mkdir,
  open,
  readdir,
  realpath,
  rmdir,
  unlink,
} from "node:fs/promises";
import type { Stats } from "node:fs";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import { CommandError } from "./npm.ts";
import { readRegular, stat } from "./workspace-files.ts";
import { includesPath } from "./filesystem-paths.ts";

const project = fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "../" : "../../", import.meta.url),
);
const protectedDirectories = [
  "engine",
  "registry",
  "schemas",
  "templates",
  "references",
  "tests",
  "dist",
  "node_modules",
  "workspaces",
  "artifacts",
  ".git",
  ".agents",
  ".codex",
  ".aws",
];

function sameEntry(first: Stats | undefined, second: Stats | undefined) {
  return Boolean(
    first && second && first.dev === second.dev && first.ino === second.ino,
  );
}

interface Destination {
  path: string;
  parentEntry: Stats;
}

export async function verifyDestination(
  requested: string,
  workspaceRoot: string,
): Promise<Destination> {
  if (
    !requested.trim() ||
    requested.includes("\0") ||
    requested.split(/[\\/]/).includes("..")
  ) {
    throw new CommandError(
      "EXPORT_PATH",
      "Choose a new output directory without parent traversal.",
    );
  }
  const lexical = resolve(requested);
  const parent = dirname(lexical);
  const info = await stat(parent);
  if (!info?.isDirectory())
    throw new CommandError(
      "EXPORT_PATH",
      "The output parent must be an existing real directory.",
    );
  const physical = await realpath(parent);
  const temp = resolve(tmpdir());
  // The OS-provided temporary path can itself use a system alias (for
  // example /var on macOS). No further symlink traversal is accepted.
  const expectedParent =
    parent === temp || includesPath(temp, parent)
      ? join(await realpath(temp), relative(temp, parent))
      : parent;
  if (physical !== expectedParent)
    throw new CommandError(
      "EXPORT_PATH",
      "Output paths cannot traverse symlinked directories.",
    );
  const path = join(physical, basename(lexical));
  const engine = await realpath(project);
  const workspace = await realpath(workspaceRoot);
  const protectedRoots = [
    workspace,
    ...protectedDirectories.map((item) => join(engine, item)),
  ];
  if (
    protectedRoots.some((item) => item === path || includesPath(item, path)) ||
    path
      .split(sep)
      .some((item) => [".git", ".codex", "node_modules"].includes(item))
  ) {
    throw new CommandError(
      "EXPORT_PATH",
      "Output must be outside managed workspaces and engine-owned directories.",
    );
  }
  if (await stat(path))
    throw new CommandError(
      "EXPORT_EXISTS",
      "The output already exists. Choose a new destination.",
    );
  return { path, parentEntry: info };
}

function safeParts(name: string): string[] {
  const parts = name.split("/");
  if (
    isAbsolute(name) ||
    parts.some(
      (part) =>
        !/^[a-zA-Z0-9_.-]+$/.test(part) || part === "." || part === "..",
    )
  ) {
    throw new CommandError("EXPORT_SOURCE", "An export file path is unsafe.");
  }
  return parts;
}

export async function publishExport(
  destination: Destination,
  files: ReadonlyMap<string, string | Buffer>,
  confirm: () => Promise<void>,
) {
  const { path, parentEntry } = destination;
  const parent = dirname(path);
  if (
    !sameEntry(parentEntry, await stat(parent)) ||
    (await realpath(parent)) !== parent
  ) {
    throw new CommandError(
      "EXPORT_PATH",
      "The export parent changed during verification.",
    );
  }
  try {
    await mkdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new CommandError(
        "EXPORT_EXISTS",
        "The destination appeared during verification. It was preserved.",
      );
    throw error;
  }

  const directories = new Map<string, Stats>();
  const root = (await stat(path))!;
  directories.set(path, root);
  const written: {
    file: string;
    identity: Stats;
    expected: Buffer;
    complete: boolean;
  }[] = [];
  const marker = join(path, ".export-pending");

  async function checkDirectory(directory: string) {
    if (
      !sameEntry(await stat(parent), parentEntry) ||
      (await realpath(parent)) !== parent
    ) {
      throw new CommandError(
        "EXPORT_PATH",
        "The export parent changed during publication.",
      );
    }
    let next = directory;
    while (next !== parent) {
      const entry = await stat(next);
      if (!entry?.isDirectory() || !sameEntry(entry, directories.get(next))) {
        throw new CommandError(
          "EXPORT_PATH",
          "An output directory changed during publication.",
        );
      }
      next = dirname(next);
    }
  }

  async function write(file: string, content: string | Buffer) {
    await checkDirectory(dirname(file));
    const handle = await open(file, "wx");
    try {
      const entry = {
        file,
        identity: await handle.stat(),
        expected: Buffer.from(content),
        complete: false,
      };
      written.push(entry);
      await handle.writeFile(content);
      entry.complete = true;
    } finally {
      await handle.close();
    }
  }

  try {
    await write(marker, "Verified export publication in progress.\n");
    for (const [name, content] of files) {
      const parts = safeParts(name);
      let directory = path;
      for (const part of parts.slice(0, -1)) {
        await checkDirectory(directory);
        directory = join(directory, part);
        if (!directories.has(directory)) {
          await mkdir(directory);
          directories.set(directory, (await stat(directory))!);
        }
      }
      await write(join(directory, parts.at(-1)!), content);
    }
    await confirm();
    for (const [directory] of directories) {
      await checkDirectory(directory);
      const expected = [
        ...[...directories.keys()].filter(
          (child) => dirname(child) === directory,
        ),
        ...written
          .filter(({ file }) => dirname(file) === directory)
          .map(({ file }) => file),
      ]
        .map((entry) => basename(entry))
        .sort();
      if (
        JSON.stringify((await readdir(directory)).sort()) !==
        JSON.stringify(expected)
      ) {
        throw new CommandError(
          "EXPORT_CHANGED",
          "The destination acquired untracked entries during publication.",
        );
      }
    }
    for (const entry of written) {
      await checkDirectory(dirname(entry.file));
      if (
        !sameEntry(entry.identity, await stat(entry.file)) ||
        !(await readRegular(entry.file)).equals(entry.expected)
      ) {
        throw new CommandError(
          "EXPORT_CHANGED",
          "An output file changed during publication.",
        );
      }
    }
    await unlink(marker);
  } catch (error) {
    let clean = true;
    for (const { file, identity, expected, complete } of [
      ...written,
    ].reverse()) {
      if (file === marker) continue;
      try {
        await checkDirectory(dirname(file));
        if (
          !sameEntry(identity, await stat(file)) ||
          (complete && !(await readRegular(file)).equals(expected))
        ) {
          clean = false;
          continue;
        }
        await unlink(file);
      } catch {
        clean = false;
      }
    }
    for (const [directory] of [...directories].reverse()) {
      if (directory === path) continue;
      try {
        await checkDirectory(directory);
        await rmdir(directory);
      } catch {
        clean = false;
      }
    }
    if (clean) {
      try {
        await checkDirectory(path);
        const pending = written.find(({ file }) => file === marker);
        if (
          pending &&
          sameEntry(pending.identity, await stat(marker)) &&
          (await readRegular(marker)).equals(pending.expected)
        ) {
          await unlink(marker);
        }
        await rmdir(path);
      } catch {
        clean = false;
      }
    }
    if (!clean)
      throw new CommandError(
        "EXPORT_RECOVERY",
        "Publication stopped. Unrecognized output was preserved. Inspect the incomplete destination and retry at a new path.",
        String(error),
      );
    throw error;
  }
}
