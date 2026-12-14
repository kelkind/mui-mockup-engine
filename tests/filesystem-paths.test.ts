import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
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

test.skipIf(process.platform === "win32")(
  "native realpath accepts a local file and rejects a symlink escape",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "package containment "));
    try {
      const directory = join(root, "package");
      const entry = join(directory, "entry.js");
      const outside = join(root, "outside.js");
      const escaped = join(directory, "escape.js");
      await mkdir(directory);
      await writeFile(entry, "");
      await writeFile(outside, "");
      await symlink(outside, escaped);
      await expect(
        canonicalContainment(directory, entry),
      ).resolves.toMatchObject({ inside: true });
      await expect(
        canonicalContainment(directory, escaped),
      ).resolves.toMatchObject({
        resolvedEntry: escaped,
        relative: "../outside.js",
        inside: false,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
