import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CommandError, installFlags, type RunNpm } from "./npm.ts";
import { viteVersion } from "./render-config.ts";
import { packages, type Dependencies } from "./resolution.ts";
import { jsonObject, stat } from "./workspace-files.ts";
import { lockResolutionChanges, readWorkspacePins } from "./workspace-pins.ts";
import { installedPackage } from "./workspace-types.ts";

export function renderingPackage(manifest: Buffer): string {
  const value = jsonObject(manifest, "package.json");
  return (
    JSON.stringify(
      {
        ...value,
        devDependencies: {
          ...Object(value.devDependencies),
          vite: viteVersion,
        },
      },
      null,
      2,
    ) + "\n"
  );
}

export async function setupRendering(
  workspace: string,
  dependencies: Dependencies,
  npm: RunNpm,
) {
  const stage = join(workspace, ".render-setup");
  try {
    await mkdir(stage);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new CommandError(
        "RENDER_SETUP_PENDING",
        "A rendering setup is active or interrupted. See recovery instructions.",
      );
    throw error;
  }
  let preserveStage = false;
  try {
    if (
      (await stat(join(workspace, ".render-write"))) ||
      (await stat(join(workspace, ".workspace-restore"))) ||
      (await stat(join(workspace, ".npmrc")))
    ) {
      throw new CommandError(
        "RENDER_SETUP_BUSY",
        "Stop active rendering or restoration and configure npm at the user level before setup.",
      );
    }
    const installed = await stat(join(workspace, "node_modules"));
    if (installed && !installed.isDirectory())
      throw new CommandError(
        "RENDER_SETUP_PATH",
        "Workspace node_modules must be a real directory.",
      );
    const original = await readWorkspacePins(workspace, dependencies);
    if (original.vite) {
      try {
        await installedPackage(workspace, "vite", viteVersion);
      } catch {
        throw new CommandError(
          "RENDER_SETUP_DEPENDENCIES",
          "Rendering pins are already provisioned. Run restore to reinstall them.",
        );
      }
      return { status: "current", vite: viteVersion, changedResolutions: [] };
    }

    const candidate = join(stage, "candidate");
    const backup = join(stage, "previous");
    await mkdir(candidate);
    await mkdir(backup);
    await writeFile(
      join(candidate, "package.json"),
      renderingPackage(original.manifest),
    );
    await writeFile(join(candidate, "package-lock.json"), original.lock);
    await npm(
      [
        "install",
        "--package-lock-only",
        "--package-lock=true",
        ...installFlags,
      ],
      candidate,
    );
    const planned = await readWorkspacePins(candidate, dependencies);
    if (planned.vite !== viteVersion)
      throw new CommandError(
        "RENDER_SETUP_DEPENDENCIES",
        "Staged lockfile does not pin the approved Vite package.",
      );
    await npm(["ci", ...installFlags], candidate);
    await Promise.all([
      ...packages.map((name) =>
        installedPackage(candidate, name, dependencies[name]),
      ),
      installedPackage(candidate, "vite", viteVersion),
    ]);
    const staged = await readWorkspacePins(candidate, dependencies);
    if (
      !staged.lock.equals(planned.lock) ||
      !staged.manifest.equals(planned.manifest)
    ) {
      throw new CommandError(
        "RENDER_SETUP_DEPENDENCIES",
        "npm ci changed the staged package files.",
      );
    }
    const live = await readWorkspacePins(workspace, dependencies);
    if (
      !live.lock.equals(original.lock) ||
      !live.manifest.equals(original.manifest)
    ) {
      throw new CommandError(
        "RENDER_SETUP_CHANGED",
        "Workspace dependency files changed during provisioning.",
      );
    }

    const changedResolutions = lockResolutionChanges(
      original.lock,
      staged.lock,
    );

    const saved: string[] = [];
    const published: string[] = [];
    try {
      for (const name of [
        "package.json",
        "package-lock.json",
        "node_modules",
      ]) {
        if (await stat(join(workspace, name))) {
          await rename(join(workspace, name), join(backup, name));
          saved.push(name);
        }
        await rename(join(candidate, name), join(workspace, name));
        published.push(name);
      }
    } catch (error) {
      try {
        for (const name of published.reverse())
          await rename(join(workspace, name), join(candidate, name));
        for (const name of saved.reverse())
          await rename(join(backup, name), join(workspace, name));
      } catch (rollback) {
        preserveStage = true;
        throw new CommandError(
          "RENDER_SETUP_RECOVERY",
          "Provisioning rollback failed. Keep the staging directory and follow recovery instructions.",
          String(rollback),
        );
      }
      throw error;
    }
    return { status: "provisioned", vite: viteVersion, changedResolutions };
  } finally {
    if (!preserveStage) await rm(stage, { recursive: true, force: true });
  }
}
