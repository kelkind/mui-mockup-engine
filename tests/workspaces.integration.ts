import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import semver from "semver";
import { npmJson, runNpm } from "../engine/npm.ts";
import { core } from "../engine/resolution.ts";
import {
  resolveWorkspaceDependencies,
  Workspaces,
} from "../engine/workspaces.ts";

const root = await mkdtemp(join(tmpdir(), "mui-integration-"));
const workspaces = new Workspaces(root, runNpm);
try {
  for (const selector of ["5", "7", "latest"]) {
    const workspace = await workspaces.init(`mui-${selector}`, selector);
    const version = workspace.resolvedMui;
    if (selector === "latest") {
      assert.equal(
        version,
        npmJson(
          await runNpm(["view", core, "dist-tags.latest", "--json"]),
          core,
        ),
      );
      assert.deepEqual(
        await resolveWorkspaceDependencies(selector, runNpm),
        workspace.dependencies,
      );
    } else {
      assert.equal(semver.major(version), Number(selector));
    }
    assert.equal(
      workspace.dependencies.react,
      workspace.dependencies["react-dom"],
    );
    const path = join(root, workspace.name);
    for (const [pkg, pin] of Object.entries(workspace.dependencies)) {
      const installed = JSON.parse(
        await readFile(join(path, "node_modules", pkg, "package.json"), "utf8"),
      );
      assert.equal(installed.version, pin);
    }
    const lockPath = join(path, "package-lock.json");
    const original = await readFile(lockPath);
    assert.deepEqual(await workspaces.inspect(workspace.name), workspace);
    await workspaces.restore(workspace.name);
    assert.deepEqual(await readFile(lockPath), original);
    console.log(
      `${selector}: installed and restored ${version} (React ${workspace.dependencies.react})`,
    );
  }
  const list = await workspaces.list();
  assert.equal(list.length, 3);
  assert.notEqual(list[0].resolvedMui, list[1].resolvedMui);
} finally {
  await rm(root, { recursive: true, force: true });
}
