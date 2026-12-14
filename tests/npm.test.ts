import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findWindowsNpmCli } from "../engine/npm.ts";

describe("Windows npm discovery", () => {
  let root: string;
  let node: string;
  let bundled: string;
  let inherited: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "npm installation "));
    node = join(root, "Node with spaces", "node.exe");
    bundled = join(dirname(node), "node_modules", "npm", "bin", "npm-cli.js");
    inherited = join(root, "other npm", "bin", "npm-cli.js");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function createFile(file: string) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "");
  }

  it("prefers the npm CLI beside Node over an inherited entry point", async () => {
    await createFile(bundled);
    await createFile(inherited);
    await expect(findWindowsNpmCli(node, inherited)).resolves.toBe(bundled);
  });

  it("uses a valid inherited npm CLI when npm is installed separately", async () => {
    await mkdir(bundled, { recursive: true });
    await createFile(inherited);
    await expect(findWindowsNpmCli(node, inherited)).resolves.toBe(inherited);
  });

  it("rejects missing, relative, and wrapper entry points", async () => {
    const wrapper = join(root, "npm.cmd");
    await createFile(wrapper);
    for (const candidate of [inherited, "npm-cli.js", wrapper]) {
      await expect(findWindowsNpmCli(node, candidate)).rejects.toMatchObject({
        code: "NPM_NOT_FOUND",
      });
    }
  });
});
