import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { expect, test, vi } from "vitest";
import { canonicalContainment } from "../engine/filesystem-paths.ts";

test("Windows aliases, drive casing, separators, and spaces identify one package", async () => {
  const expected = "C:\\Users\\Runner Admin\\Package Cache\\material";
  const resolved = "c:/Users/RUNNER~1/PACKAG~1/material/styles/index.js";
  const canonicalize = vi.fn(async (input: string) =>
    input === expected
      ? expected
      : "c:/Users/Runner Admin/Package Cache/material/styles/index.js",
  );
  await expect(
    canonicalContainment(expected, resolved, canonicalize, win32),
  ).resolves.toMatchObject({
    expectedDirectory: expected,
    resolvedEntry: resolved,
    canonicalDirectory: expected,
    canonicalEntry:
      "c:/Users/Runner Admin/Package Cache/material/styles/index.js",
    relative: "styles\\index.js",
    inside: true,
  });
  expect(canonicalize.mock.calls).toEqual([[expected], [resolved]]);
});

test.each([
  ["package/styles/index.js", true],
  ["package-other/styles/index.js", false],
  ["package/../outside/index.js", false],
  ["package", false],
  ["Package/styles/index.js", false],
])("POSIX package containment for %s", async (entry, inside) => {
  const root = "/workspace with spaces";
  const canonicalize = async (file: string) => posix.resolve(file);
  await expect(
    canonicalContainment(
      `${root}/package`,
      `${root}/${entry}`,
      canonicalize,
      posix,
    ),
  ).resolves.toMatchObject({ inside });
});

test.each([
  ["C:/package-copy/styles/index.js", "..\\package-copy\\styles\\index.js"],
  ["C:\\package\\..\\outside\\index.js", "..\\outside\\index.js"],
  ["D:/outside/index.js", "D:\\outside\\index.js"],
])("Windows rejects escapes to %s", async (entry, relative) => {
  const canonicalize = async (file: string) => win32.resolve(file);
  await expect(
    canonicalContainment("C:/package", entry, canonicalize, win32),
  ).resolves.toMatchObject({ relative, inside: false });
});

test("canonical containment rejects a path resolved outside despite a nested input path", async () => {
  const packageRoot = "/workspace/package";
  const link = "/workspace/package/escape.js";
  const canonicalize = async (path: string) =>
    path === link ? "/workspace/outside.js" : path;
  await expect(
    canonicalContainment(packageRoot, link, canonicalize, posix),
  ).resolves.toMatchObject({
    resolvedEntry: link,
    relative: "../outside.js",
    inside: false,
  });
});

test("native realpath accepts a real file inside a package", async () => {
  const root = await mkdtemp(join(tmpdir(), "package containment "));
  try {
    const directory = join(root, "package");
    const entry = join(directory, "entry.js");
    await mkdir(directory);
    await writeFile(entry, "");
    await expect(canonicalContainment(directory, entry)).resolves.toMatchObject(
      { inside: true },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
