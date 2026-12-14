import { manageExport, type ExportOperation } from "./exporting.ts";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describeFailure } from "./system-errors.ts";
import { stat, readRegular, jsonObject } from "./workspace-files.ts";
import { readLock, readWorkspacePins } from "./workspace-pins.ts";
import { CommandError, installFlags, type RunNpm } from "./npm.ts";
import { manageRevision } from "./revisions.ts";
import { manageRendering } from "./rendering.ts";
import { manageGeneration } from "./generation.ts";
import { manageTheme } from "./themes.ts";
import { inspectComponent, listComponents } from "./component-types.ts";
import { manageSpecification } from "./specifications.ts";
import {
  core,
  isStable,
  packages,
  resolveDependencies,
  validateSelector,
  type Dependencies,
} from "./resolution.ts";

export interface Workspace {
  schemaVersion: 1;
  id: string;
  name: string;
  requestedMui: string;
  resolvedMui: string;
  dependencies: Dependencies;
  nodeVersion: string;
  npmVersion: string;
  createdAt: string;
}

function validateName(name: string): void {
  if (
    !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(name)
  ) {
    throw new CommandError(
      "INVALID_NAME",
      "Use 1–63 lowercase letters, digits, or hyphens, starting with a letter or digit. Reserved device names are unavailable.",
    );
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
}

async function writeManifest(
  path: string,
  dependencies: Dependencies,
): Promise<void> {
  const {
    "@types/react": reactTypes,
    "@types/react-dom": domTypes,
    ...runtime
  } = dependencies;
  await writeJson(join(path, "package.json"), {
    name: "mui-mockup-workspace",
    version: "0.0.0",
    private: true,
    dependencies: runtime,
    devDependencies: {
      "@types/react": reactTypes,
      "@types/react-dom": domTypes,
    },
  });
}

export async function resolveWorkspaceDependencies(
  selector: string,
  npm: RunNpm,
): Promise<Dependencies> {
  const { dependencies } = await resolveDependencies(selector, npm);
  const scratch = await mkdtemp(join(tmpdir(), "mui-resolve-"));
  try {
    await writeManifest(scratch, dependencies);
    await npm(
      [
        "install",
        "--package-lock-only",
        "--package-lock=true",
        ...installFlags,
      ],
      scratch,
    );
    await readLock(join(scratch, "package-lock.json"), dependencies);
    return dependencies;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function initializationFailure(
  error: unknown,
  operation: string,
  path: string,
) {
  if (error instanceof CommandError) {
    if (error.code === "WORKSPACE_EXISTS") return error;
    return new CommandError(
      error.code,
      error.message,
      [`Workspace initialization: ${operation} at ${path}.`, error.detail]
        .filter(Boolean)
        .join("\n"),
    );
  }
  const code = (error as NodeJS.ErrnoException)?.code ?? "WORKSPACE_INIT";
  return new CommandError(
    code,
    `Workspace initialization failed while attempting to ${operation}.`,
    describeFailure(error, operation, path),
  );
}

export class Workspaces {
  private readonly root: string;

  private readonly npm: RunNpm;

  constructor(root: string, npm: RunNpm) {
    this.root = resolve(root);
    this.npm = npm;
  }

  private async rootExists(): Promise<boolean> {
    const info = await stat(this.root);
    if (!info) return false;
    if (!info.isDirectory()) {
      throw new CommandError(
        "INVALID_WORKSPACE_ROOT",
        "The workspace root must be a real directory.",
      );
    }
    return true;
  }

  private async pathFor(name: string): Promise<string> {
    validateName(name);
    const path = join(this.root, name);
    const info = (await this.rootExists()) ? await stat(path) : undefined;
    if (!info)
      throw new CommandError(
        "WORKSPACE_NOT_FOUND",
        `Workspace "${name}" does not exist.`,
      );
    if (!info.isDirectory())
      throw new CommandError(
        "INVALID_WORKSPACE",
        `Workspace "${name}" must be a real directory.`,
      );
    return path;
  }

  async init(name: string, selector = "latest"): Promise<Workspace> {
    validateName(name);
    validateSelector(selector);
    try {
      if (!(await this.rootExists()))
        await mkdir(this.root, { recursive: true });
      await this.rootExists();
    } catch (error) {
      throw initializationFailure(error, "prepare workspace root", this.root);
    }
    const destination = join(this.root, name);
    const reservation = join(this.root, `.init-${name}`);
    const duplicate = () =>
      new CommandError(
        "WORKSPACE_EXISTS",
        `Workspace "${name}" already exists or is being initialized.`,
      );
    try {
      if (await stat(destination)) throw duplicate();
    } catch (error) {
      throw initializationFailure(
        error,
        "check workspace destination",
        destination,
      );
    }
    try {
      await mkdir(reservation);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw duplicate();
      throw initializationFailure(
        error,
        "reserve workspace staging",
        reservation,
      );
    }

    let step = "check workspace destination";
    let path = destination;
    let failure: CommandError | undefined;
    try {
      if (await stat(destination)) throw duplicate();
      step = "create staged workspace";
      path = reservation;
      const stage = await mkdtemp(join(reservation, "project-"));
      path = stage;
      step = "resolve pinned dependencies";
      const { dependencies, npmVersion } = await resolveDependencies(
        selector,
        this.npm,
      );
      step = "write staged package manifest";
      await writeManifest(stage, dependencies);
      step = "install pinned dependencies";
      await this.npm(
        ["install", "--package-lock=true", ...installFlags],
        stage,
      );
      step = "verify staged dependency lockfile";
      await readLock(join(stage, "package-lock.json"), dependencies);
      step = "inspect staged node_modules";
      if (!(await stat(join(stage, "node_modules")))?.isDirectory()) {
        throw new CommandError(
          "NPM_ERROR",
          "npm install did not create node_modules.",
        );
      }
      const workspace: Workspace = {
        schemaVersion: 1,
        id: randomUUID(),
        name,
        requestedMui: selector,
        resolvedMui: dependencies[core],
        dependencies,
        nodeVersion: process.version,
        npmVersion,
        createdAt: new Date().toISOString(),
      };
      step = "initialize and validate the default theme";
      await manageTheme(stage, workspace.resolvedMui, { action: "reset" });
      step = "write workspace metadata";
      await writeJson(join(stage, "workspace.json"), workspace);
      step = "check workspace destination";
      path = destination;
      if (await stat(destination)) throw duplicate();
      step = "publish staged workspace by rename";
      path = `${stage} -> ${destination}`;
      await rename(stage, destination);
      return workspace;
    } catch (error) {
      failure = initializationFailure(error, step, path);
      throw failure;
    } finally {
      try {
        await rm(reservation, { recursive: true, force: true });
      } catch (error) {
        const cleanup = initializationFailure(
          error,
          "remove staging",
          reservation,
        );
        if (!failure) throw cleanup;
        throw new CommandError(
          failure.code,
          failure.message,
          [failure.detail, cleanup.message, cleanup.detail]
            .filter(Boolean)
            .join("\n"),
        );
      }
    }
  }

  private async readMetadata(path: string, name: string): Promise<Workspace> {
    const workspace = jsonObject(
      await readRegular(join(path, "workspace.json")),
      "workspace.json",
    );
    const deps = workspace.dependencies as Dependencies | undefined;
    if (
      workspace.schemaVersion !== 1 ||
      workspace.name !== name ||
      typeof workspace.id !== "string" ||
      !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(
        workspace.id,
      ) ||
      typeof workspace.requestedMui !== "string" ||
      typeof workspace.nodeVersion !== "string" ||
      typeof workspace.npmVersion !== "string" ||
      typeof workspace.createdAt !== "string" ||
      !Number.isFinite(Date.parse(workspace.createdAt)) ||
      !deps ||
      Object.keys(deps).length !== packages.length ||
      !packages.every(
        (pkg) => typeof deps[pkg] === "string" && isStable(deps[pkg]),
      ) ||
      workspace.resolvedMui !== deps[core]
    ) {
      throw new CommandError(
        "INVALID_WORKSPACE",
        `Invalid workspace metadata for "${name}".`,
      );
    }
    return workspace as unknown as Workspace;
  }

  async inspect(name: string): Promise<Workspace> {
    return this.readMetadata(await this.pathFor(name), name);
  }

  async theme(name: string, operation: Parameters<typeof manageTheme>[2]) {
    const path = await this.pathFor(name);
    const workspace = await this.readMetadata(path, name);
    return manageTheme(path, workspace.resolvedMui, operation);
  }

  async component(name: string, id?: string) {
    const path = await this.pathFor(name);
    const workspace = await this.readMetadata(path, name);
    return id === undefined
      ? listComponents(path, workspace.dependencies)
      : inspectComponent(path, workspace.dependencies, id);
  }

  async spec(
    name: string,
    operation: Parameters<typeof manageSpecification>[2],
  ) {
    const path = await this.pathFor(name);
    return manageSpecification(
      path,
      async () => (await this.readMetadata(path, name)).dependencies,
      operation,
    );
  }

  async revision(
    name: string,
    operation: Parameters<typeof manageRevision>[2],
  ) {
    const path = await this.pathFor(name);
    await this.readMetadata(path, name);
    return manageRevision(
      path,
      async () => (await this.readMetadata(path, name)).dependencies,
      operation,
    );
  }

  async generation(
    name: string,
    operation: Parameters<typeof manageGeneration>[2],
  ) {
    const path = await this.pathFor(name);
    return manageGeneration(
      path,
      async () => (await this.readMetadata(path, name)).dependencies,
      operation,
    );
  }

  async rendering(
    name: string,
    operation: Parameters<typeof manageRendering>[3],
  ) {
    const path = await this.pathFor(name);
    return manageRendering(
      path,
      async () => (await this.readMetadata(path, name)).dependencies,
      this.npm,
      operation,
    );
  }

  async export(name: string, operation: ExportOperation) {
    const path = await this.pathFor(name);
    return manageExport(
      path,
      this.root,
      async () => (await this.readMetadata(path, name)).dependencies,
      this.npm,
      operation,
    );
  }

  async list(): Promise<Workspace[]> {
    if (!(await this.rootExists())) return [];
    const entries = await readdir(this.root, { withFileTypes: true });
    const results: Workspace[] = [];
    for (const entry of entries.sort((a, b) =>
      a.name < b.name ? -1 : Number(a.name > b.name),
    )) {
      if (
        !entry.isDirectory() ||
        entry.name.startsWith(".") ||
        !(await stat(join(this.root, entry.name, "workspace.json")))
      )
        continue;
      results.push(await this.inspect(entry.name));
    }
    return results;
  }

  async restore(name: string): Promise<Workspace> {
    const path = await this.pathFor(name);
    const marker = join(path, ".workspace-restore");
    try {
      await mkdir(marker);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new CommandError(
          "WORKSPACE_RESTORE_PENDING",
          "Workspace restoration is active or interrupted.",
        );
      throw error;
    }
    try {
      if (
        (await stat(join(path, ".render-setup"))) ||
        (await stat(join(path, ".render-write"))) ||
        (await stat(join(path, ".revision-write")))
      ) {
        throw new CommandError(
          "WORKSPACE_RENDER_BUSY",
          "Finish rendering or rendering setup before restoring dependencies.",
        );
      }
      const workspace = await this.readMetadata(path, name);
      const { lock } = await readWorkspacePins(path, workspace.dependencies);
      const lockPath = join(path, "package-lock.json");
      if (await stat(join(path, ".npmrc"))) {
        throw new CommandError(
          "INVALID_WORKSPACE",
          "Configure npm at the user level for workspace restoration.",
        );
      }
      const installed = await stat(join(path, "node_modules"));
      if (installed && !installed.isDirectory()) {
        throw new CommandError(
          "INVALID_WORKSPACE",
          "node_modules must be a real directory when present.",
        );
      }
      await this.npm(["ci", ...installFlags], path);
      if (!(await readRegular(lockPath)).equals(lock)) {
        throw new CommandError(
          "NPM_ERROR",
          "npm ci unexpectedly changed the lockfile.",
        );
      }
      return workspace;
    } finally {
      await rm(marker, { recursive: true, force: true });
    }
  }
}
