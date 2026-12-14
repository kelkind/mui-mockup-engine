import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { format } from "prettier";
import {
  createManifest,
  formatterVersion,
  generatorVersion,
  hash,
  manifestJson,
  parseManifest,
  type GenerationManifest,
  type InputHashes,
} from "./generation-manifest.ts";
import { validateRegistry } from "./mockup.ts";
import { validateScreenSources } from "./mockup-types.ts";
import { CommandError } from "./npm.ts";
import { packages, type Dependencies } from "./resolution.ts";
import { emitScreens, mapScreenSource } from "./screen-source.ts";
import { readAcceptedSpecification } from "./specifications.ts";
import { parseTheme, themeSource } from "./theme-config.ts";
import { readRegular, stat } from "./workspace-files.ts";
import { readWorkspacePins } from "./workspace-pins.ts";
import { installedPackage } from "./workspace-types.ts";

type ReadPins = () => Promise<Dependencies>;
type GenerationOperation =
  | { action: "inspect" }
  | { action: "generate"; force: boolean };

async function requireDirectory(path: string): Promise<boolean> {
  const info = await stat(path);
  if (info && !info.isDirectory())
    throw new CommandError(
      "GENERATION_PATH",
      `Expected a real directory at ${path}.`,
    );
  return Boolean(info);
}

async function readInputs(workspace: string, readPins: ReadPins) {
  if (
    (await stat(join(workspace, ".render-setup"))) ||
    (await stat(join(workspace, ".workspace-restore")))
  ) {
    throw new CommandError(
      "GENERATION_INPUTS",
      "Workspace dependency provisioning or restoration is pending.",
    );
  }
  if (await stat(join(workspace, ".theme-write"))) {
    throw new CommandError(
      "GENERATION_INPUTS",
      "Theme update is pending. Complete theme recovery before generating.",
    );
  }
  const spec = await readAcceptedSpecification(workspace);
  if (!spec)
    throw new CommandError(
      "GENERATION_INPUTS",
      "No accepted spec/mockup.json. Use spec create first.",
    );

  const dependencies = await readPins();
  const pins = Object.fromEntries(
    packages.map((name) => [name, dependencies[name]]),
  ) as Dependencies;
  const { manifest, lock } = await readWorkspacePins(workspace, pins);
  const theme = await readRegular(join(workspace, "theme.json"));
  const source = await readRegular(join(workspace, "src", "theme.ts"));
  if (
    !source.equals(
      Buffer.from(themeSource(parseTheme(theme.toString("utf8")))),
    ) ||
    (await stat(join(workspace, ".theme-write")))
  ) {
    throw new CommandError(
      "GENERATION_INPUTS",
      "Workspace theme files are stale or pending. Recover them with the theme commands.",
    );
  }
  const inputs: InputHashes = {
    specification: hash(spec.text),
    theme: hash(theme),
    themeSource: hash(source),
    lockfile: hash(lock),
    packageManifest: hash(manifest),
  };
  return {
    inputs,
    pins,
    document: spec.document,
    themeSource: source.toString("utf8"),
  };
}

async function readArtifacts(directory: string) {
  const present = await requireDirectory(directory);
  const root = present ? await readdir(directory, { withFileTypes: true }) : [];
  const manifestEntry = root.find((item) => item.name === "manifest.json");
  let manifest: GenerationManifest | undefined;
  let manifestText: string | undefined;
  let error: CommandError | undefined;
  if (manifestEntry?.isFile()) {
    manifestText = (
      await readRegular(join(directory, "manifest.json"))
    ).toString("utf8");
    try {
      manifest = parseManifest(manifestText);
    } catch (failure) {
      if (!(failure instanceof CommandError)) throw failure;
      error = failure;
    }
  } else if (root.length)
    error = new CommandError(
      "GENERATION_MANIFEST",
      "Output has no trusted manifest. Move it aside before generating.",
    );

  const unexpectedFiles: string[] = [];
  const actual = new Map<string, string>();
  async function track(path: string, isFile: boolean) {
    if (!isFile || !manifest || !Object.hasOwn(manifest.files, path)) {
      unexpectedFiles.push(path);
      return;
    }
    actual.set(path, hash(await readRegular(join(directory, path))));
  }

  for (const entry of root) {
    if (entry.name === "manifest.json" && entry.isFile()) continue;
    if (entry.name === "screens" && entry.isDirectory() && manifest) {
      for (const child of await readdir(join(directory, "screens"), {
        withFileTypes: true,
      })) {
        await track(`screens/${child.name}`, child.isFile());
      }
    } else await track(entry.name, entry.isFile());
  }

  const missingFiles = manifest
    ? Object.keys(manifest.files)
        .filter((file) => !actual.has(file))
        .sort()
    : present && !manifestEntry
      ? ["manifest.json"]
      : [];
  const modifiedFiles = manifest
    ? Object.keys(manifest.files).filter(
        (file) =>
          actual.has(file) && actual.get(file) !== manifest?.files[file],
      )
    : [];
  if (manifest && manifestText !== manifestJson(manifest))
    modifiedFiles.push("manifest.json");
  modifiedFiles.sort();
  unexpectedFiles.sort();
  const fingerprint = hash(
    JSON.stringify([
      present,
      manifestText,
      [...actual].sort(([a], [b]) => (a < b ? -1 : Number(a > b))),
      unexpectedFiles,
    ]),
  );
  return {
    present,
    manifest,
    error,
    missingFiles,
    modifiedFiles,
    unexpectedFiles,
    fingerprint,
  };
}

function checkOwnership(
  artifacts: Awaited<ReturnType<typeof readArtifacts>>,
  force: boolean,
) {
  if (artifacts.error) {
    throw new CommandError(
      artifacts.error.code,
      `${artifacts.error.message} Restore its manifest or move the output directory aside before retrying.`,
    );
  }
  if (artifacts.unexpectedFiles.length) {
    throw new CommandError(
      "GENERATION_UNTRACKED",
      "Move untracked or unsafe files out of src/generated before generating.",
      artifacts.unexpectedFiles.join("\n"),
    );
  }
  if (artifacts.modifiedFiles.length && !force) {
    throw new CommandError(
      "GENERATION_MODIFIED",
      "Generated files have local edits. Preserve them elsewhere or use generate --force to replace tracked files.",
      artifacts.modifiedFiles.join("\n"),
    );
  }
}

interface GenerationInspection {
  status: "missing" | "current" | "stale" | "damaged" | "blocked" | "pending";
  inputConsistency: "current" | "stale" | "unknown";
  staleInputs: string[];
  screens: Omit<GenerationManifest["screens"][number], "ranges">[];
  missingFiles: string[];
  modifiedFiles: string[];
  unexpectedFiles: string[];
  diagnostics: { code: string; message: string }[];
}

async function inspectGeneration(
  workspace: string,
  readPins: ReadPins,
  directory: string,
  stage: string,
): Promise<GenerationInspection> {
  const beganPending = Boolean(await stat(stage));
  const artifacts = await readArtifacts(directory).catch(async (error) => {
    if (!beganPending && !(await stat(stage))) throw error;
    return undefined;
  });
  if (!artifacts)
    return {
      status: "pending",
      inputConsistency: "unknown",
      staleInputs: [],
      screens: [],
      missingFiles: [],
      modifiedFiles: [],
      unexpectedFiles: [],
      diagnostics: [
        {
          code: "GENERATION_PENDING",
          message:
            "A generation transaction is active or interrupted. See recovery instructions.",
        },
      ],
    };
  const diagnostics: { code: string; message: string }[] = [];
  if (artifacts.error)
    diagnostics.push({
      code: artifacts.error.code,
      message: artifacts.error.message,
    });
  if (artifacts.unexpectedFiles.length)
    diagnostics.push({
      code: "GENERATION_UNTRACKED",
      message: "Output includes untracked or unsafe entries.",
    });
  let inputConsistency: "current" | "stale" | "unknown" = "unknown";
  const staleInputs: string[] = [];
  try {
    const snapshot = await readInputs(workspace, readPins);
    const manifest = artifacts.manifest;
    if (manifest) {
      for (const key of Object.keys(snapshot.inputs) as (keyof InputHashes)[]) {
        if (snapshot.inputs[key] !== manifest.inputs[key])
          staleInputs.push(key);
      }
      if (
        packages.some(
          (name) => snapshot.pins[name] !== manifest.dependencies[name],
        )
      )
        staleInputs.push("dependencies");
      if (generatorVersion !== manifest.generatorVersion)
        staleInputs.push("generatorVersion");
      if (formatterVersion !== manifest.formatterVersion)
        staleInputs.push("formatterVersion");
      inputConsistency = staleInputs.length ? "stale" : "current";
    }
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    diagnostics.push({ code: error.code, message: error.message });
    if (artifacts.manifest) {
      inputConsistency = "stale";
      staleInputs.push("prerequisites");
    }
  }
  const pending = beganPending || Boolean(await stat(stage));
  if (pending)
    diagnostics.push({
      code: "GENERATION_PENDING",
      message:
        "A generation transaction is active or interrupted. See recovery instructions.",
    });
  const status = pending
    ? "pending"
    : artifacts.error || artifacts.unexpectedFiles.length
      ? "blocked"
      : !artifacts.manifest
        ? "missing"
        : artifacts.missingFiles.length || artifacts.modifiedFiles.length
          ? "damaged"
          : inputConsistency === "current"
            ? "current"
            : "stale";
  return {
    status,
    inputConsistency,
    staleInputs,
    screens:
      artifacts.manifest?.screens.map(({ id, exportName, file, viewport }) => ({
        id,
        exportName,
        file,
        viewport,
      })) ?? [],
    missingFiles: artifacts.missingFiles,
    modifiedFiles: artifacts.modifiedFiles,
    unexpectedFiles: artifacts.unexpectedFiles,
    diagnostics,
  };
}

async function formatSource(source: string) {
  return format(source, { parser: "typescript", endOfLine: "lf" });
}

export async function manageGeneration(
  workspace: string,
  readPins: ReadPins,
  operation: GenerationOperation,
) {
  const src = join(workspace, "src");
  const directory = join(src, "generated");
  const stage = join(src, ".generation-write");
  const hasSrc = await requireDirectory(src);
  if (operation.action === "inspect")
    return inspectGeneration(workspace, readPins, directory, stage);
  if (!hasSrc)
    throw new CommandError(
      "GENERATION_INPUTS",
      "Workspace has no generated theme. Initialize the theme first.",
    );

  try {
    await mkdir(stage);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new CommandError(
        "GENERATION_PENDING",
        "A generation transaction is active or interrupted. See recovery instructions.",
      );
    }
    throw error;
  }

  const candidate = join(stage, "candidate");
  const prior = join(stage, "previous");
  let keepStage = false;
  try {
    const old = await readArtifacts(directory);
    checkOwnership(old, operation.force);
    const original = await readInputs(workspace, readPins);
    try {
      await Promise.all(
        packages.map((pkg) =>
          installedPackage(workspace, pkg, original.pins[pkg]),
        ),
      );
    } catch (error) {
      throw new CommandError(
        "GENERATION_DEPENDENCIES",
        "Cannot verify installed workspace pins. Run restore first.",
        String(error),
      );
    }

    const warnings = validateRegistry(original.document);
    const screens = await Promise.all(
      emitScreens(original.document).map(async (screen) => {
        const source = await formatSource(screen.source);
        return { screen, source, ranges: mapScreenSource(screen, source) };
      }),
    );
    const index = await formatSource(
      screens
        .map(
          ({ screen }) =>
            `export { ${screen.exportName} } from ${JSON.stringify("./" + screen.file.slice(0, -4))};`,
        )
        .join("\n"),
    );
    const sources = new Map([
      ["index.ts", index],
      ...screens.map(({ screen, source }) => [screen.file, source] as const),
    ]);
    await validateScreenSources(
      workspace,
      original.pins,
      screens,
      new Map([
        [join(directory, "index.ts"), index],
        [join(src, "theme.ts"), original.themeSource],
      ]),
    );
    const manifest = createManifest(
      original.inputs,
      original.pins,
      screens.map(({ screen, ranges }) => ({
        id: screen.id,
        exportName: screen.exportName,
        file: screen.file,
        viewport: screen.viewport,
        ranges,
      })),
      sources,
    );

    await mkdir(join(candidate, "screens"), { recursive: true });
    await Promise.all(
      [...sources, ["manifest.json", manifestJson(manifest)] as const].map(
        ([name, source]) =>
          writeFile(join(candidate, name), source, { flag: "wx" }),
      ),
    );

    async function confirmInputs() {
      let current: Awaited<ReturnType<typeof readInputs>>;
      try {
        current = await readInputs(workspace, readPins);
      } catch (error) {
        throw new CommandError(
          "GENERATION_CHANGED",
          "Authoritative inputs changed during generation.",
          String(error),
        );
      }
      if (
        Object.keys(original.inputs).some(
          (key) =>
            original.inputs[key as keyof InputHashes] !==
            current.inputs[key as keyof InputHashes],
        ) ||
        packages.some((name) => current.pins[name] !== original.pins[name])
      ) {
        throw new CommandError(
          "GENERATION_CHANGED",
          "Authoritative inputs changed during generation. Retry from the current inputs.",
        );
      }
    }

    const latest = await readArtifacts(directory);
    if (latest.fingerprint !== old.fingerprint) {
      throw new CommandError(
        "GENERATION_CHANGED",
        "Existing generated files changed during generation. Retry after checking the output.",
      );
    }
    await confirmInputs();

    let backedUp = false;
    let published = false;
    try {
      if (old.present) {
        await rename(directory, prior);
        backedUp = true;
      }
      await rename(candidate, directory);
      published = true;
      await confirmInputs();
    } catch (error) {
      try {
        if (published) await rename(directory, candidate);
        if (backedUp) await rename(prior, directory);
      } catch (rollback) {
        keepStage = true;
        throw new CommandError(
          "GENERATION_RECOVERY",
          "Publication rollback failed. Preserve the staging directory and follow recovery instructions.",
          `${error}\n${rollback}`,
        );
      }
      throw error;
    }

    return {
      status: "generated",
      directory: "src/generated",
      manifest: "src/generated/manifest.json",
      screens: manifest.screens.map(({ id, exportName, file }) => ({
        id,
        exportName,
        file,
      })),
      warnings,
    };
  } finally {
    if (!keepStage) await rm(stage, { recursive: true, force: true });
  }
}

export async function currentGeneration(workspace: string, readPins: ReadPins) {
  const src = join(workspace, "src");
  await requireDirectory(src);
  const directory = join(src, "generated");
  const stage = join(src, ".generation-write");
  const inspection = await inspectGeneration(
    workspace,
    readPins,
    directory,
    stage,
  );
  if (inspection.status !== "current") {
    throw new CommandError(
      "RENDER_GENERATION",
      "Rendering requires current, unmodified generated source. Use generation inspect and generate.",
      JSON.stringify(inspection),
    );
  }
  const artifacts = await readArtifacts(directory);
  const snapshot = await readInputs(workspace, readPins);
  const manifest = artifacts.manifest;
  if (
    !manifest ||
    artifacts.error ||
    artifacts.missingFiles.length ||
    artifacts.modifiedFiles.length ||
    artifacts.unexpectedFiles.length ||
    JSON.stringify(snapshot.inputs) !== JSON.stringify(manifest.inputs) ||
    manifest.generatorVersion !== generatorVersion ||
    manifest.formatterVersion !== formatterVersion ||
    packages.some(
      (name) => snapshot.pins[name] !== manifest.dependencies[name],
    ) ||
    (await stat(stage))
  ) {
    throw new CommandError(
      "RENDER_GENERATION",
      "Generated source changed while reading the rendering snapshot.",
    );
  }
  const sources = new Map(
    await Promise.all(
      Object.entries(manifest.files).map(async ([file, digest]) => {
        const bytes = await readRegular(join(directory, file));
        if (hash(bytes) !== digest)
          throw new CommandError(
            "RENDER_GENERATION",
            `Generated file changed: ${file}.`,
          );
        return [file, bytes.toString("utf8")] as const;
      }),
    ),
  );
  if (await stat(stage))
    throw new CommandError(
      "RENDER_GENERATION",
      "Generation publication is pending.",
    );
  return { ...snapshot, manifest, sources };
}
