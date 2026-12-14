import { join } from "node:path";
import { parseTheme } from "./theme-config.ts";
import { readRegular } from "./workspace-files.ts";
import { verifyDestination, publishExport } from "./export-files.ts";
import {
  exportJson,
  exportVersion,
  prepareExportSource,
  type ExportMode,
} from "./export-source.ts";
import {
  auditExportSources,
  auditPortableAssets,
  verifyExport,
} from "./export-verify.ts";
import { currentGeneration } from "./generation.ts";
import { hash } from "./generation-manifest.ts";
import { CommandError, type RunNpm } from "./npm.ts";
import { screenIdPattern } from "./render-config.ts";
import { readRevisionState, revisionHistory } from "./revision-store.ts";
import type { Dependencies } from "./resolution.ts";
import { readWorkspacePins } from "./workspace-pins.ts";

interface Selection {
  mode: ExportMode;
  screen?: string;
  entryScreen?: string;
}
export type ExportOperation =
  | ({ action: "preview" } & Selection)
  | ({ action: "write"; output: string } & Selection);

async function exportSnapshot(
  workspace: string,
  readPins: () => Promise<Dependencies>,
  verifyHistory: boolean,
) {
  const state = await readRevisionState(workspace);
  if (!state.record || !state.accepted) {
    throw new CommandError(
      "EXPORT_REVISION",
      "Create an accepted specification or use revision init to adopt a legacy workspace.",
    );
  }
  if (verifyHistory) await revisionHistory(workspace, state);
  let snapshot: Awaited<ReturnType<typeof currentGeneration>>;
  try {
    snapshot = await currentGeneration(workspace, readPins);
  } catch (error) {
    if (error instanceof CommandError && error.code === "RENDER_GENERATION") {
      throw new CommandError(
        "EXPORT_GENERATION",
        "Export requires current, unmodified generated source and theme. Use generation inspect, then fix inputs and generate explicitly.",
        error.detail ?? error.message,
      );
    }
    throw error;
  }
  const { lock } = await readWorkspacePins(workspace, snapshot.pins);
  if (
    hash(lock) !== snapshot.inputs.lockfile ||
    state.record.specificationHash !== snapshot.inputs.specification ||
    (await readRevisionState(workspace)).record?.id !== state.record.id
  ) {
    throw new CommandError(
      "EXPORT_CHANGED",
      "Workspace inputs changed while preparing the export.",
    );
  }
  return { snapshot, lock, revisionId: state.record.id };
}

export async function manageExport(
  workspace: string,
  workspaceRoot: string,
  readPins: () => Promise<Dependencies>,
  npm: RunNpm,
  operation: ExportOperation,
) {
  if (operation.mode !== "application" && operation.mode !== "components")
    throw new CommandError(
      "USAGE",
      "Export mode must be application or components.",
    );
  if (
    (operation.mode === "application" && operation.screen !== undefined) ||
    (operation.mode === "components" && operation.entryScreen !== undefined)
  ) {
    throw new CommandError(
      "USAGE",
      "Use --screen for component exports and --entry-screen for application exports.",
    );
  }
  const destination =
    operation.action === "write"
      ? await verifyDestination(operation.output, workspaceRoot)
      : undefined;
  const { snapshot, lock, revisionId } = await exportSnapshot(
    workspace,
    readPins,
    true,
  );
  const available = snapshot.manifest.screens;
  const requested = operation.screen ?? operation.entryScreen;
  const selected =
    requested === undefined
      ? available[0]
      : screenIdPattern.test(requested) &&
        available.find(({ id }) => id === requested);
  if (!selected)
    throw new CommandError(
      "EXPORT_SCREEN",
      `Unknown or invalid screen ID "${requested}".`,
    );
  const screens =
    operation.mode === "components" && operation.screen !== undefined
      ? [selected]
      : available;
  const themeBytes = await readRegular(join(workspace, "theme.json"));
  if (hash(themeBytes) !== snapshot.inputs.theme)
    throw new CommandError(
      "EXPORT_CHANGED",
      "The theme changed while planning the export.",
    );
  auditPortableAssets(
    snapshot.document,
    screens,
    parseTheme(themeBytes.toString("utf8")),
  );
  const source = await prepareExportSource(
    snapshot,
    screens,
    operation.mode,
    selected,
  );
  auditExportSources(source.files, [
    ...Object.keys(source.manifest.dependencies),
    "vite",
  ]);
  const plan = {
    mode: operation.mode,
    revisionId,
    entryScreen: operation.mode === "application" ? selected.id : null,
    screens: source.contracts,
    dependencies: source.manifest.dependencies,
    verificationDependencies: source.manifest.devDependencies,
    outputFiles: [
      ...source.files.keys(),
      "export-provenance.json",
      operation.mode === "application"
        ? "package-lock.json"
        : "dependencies.json",
    ].sort(),
  };
  const requirements = [
    "Current accepted revision, generated source and theme",
    "Independent npm install and strict TypeScript and Vite checks",
    "Registry access or a complete npm cache for the export graph",
  ];
  if (!destination)
    return {
      status: "eligible",
      ...plan,
      requirements,
      validation: { workspace: "passed", independentInstall: "pending" },
    };

  const verified = await verifyExport(
    source,
    snapshot,
    lock,
    operation.mode,
    npm,
  );
  const published = new Map<string, string | Buffer>(source.files);
  if (operation.mode === "application")
    published.set("package-lock.json", verified.lock);
  else {
    const { vite: _vite, ...developmentDependencies } =
      source.manifest.devDependencies;
    published.set(
      "dependencies.json",
      exportJson({
        schemaVersion: 1,
        dependencies: source.manifest.dependencies,
        developmentDependencies,
        peerRequirements: verified.peerRequirements,
        screens: source.contracts,
      }),
    );
  }
  published.set(
    "export-provenance.json",
    exportJson({
      schemaVersion: 1,
      exportVersion,
      generatorVersion: snapshot.manifest.generatorVersion,
      revisionId,
      specificationHash: snapshot.inputs.specification,
      themeHash: snapshot.inputs.theme,
      workspaceLockHash: snapshot.inputs.lockfile,
      verifiedLockHash: hash(verified.lock),
      mode: operation.mode,
      entryScreen: plan.entryScreen,
      screens: screens.map(({ id }) => id),
    }),
  );

  async function confirm() {
    let live: Awaited<ReturnType<typeof exportSnapshot>>;
    try {
      live = await exportSnapshot(workspace, readPins, false);
    } catch (error) {
      throw new CommandError(
        "EXPORT_CHANGED",
        "Current source, revision or dependency inputs changed during export verification.",
        error instanceof CommandError
          ? (error.detail ?? error.message)
          : String(error),
      );
    }
    if (
      live.revisionId !== revisionId ||
      live.snapshot.manifest.integrity !== snapshot.manifest.integrity ||
      !live.lock.equals(lock)
    ) {
      throw new CommandError(
        "EXPORT_CHANGED",
        "Current source, revision or dependency inputs changed during export verification.",
      );
    }
  }
  await confirm();
  await publishExport(destination, published, confirm);
  return {
    status: "exported",
    output: destination.path,
    ...plan,
    validation: verified.validation,
    changedTransitiveResolutions: verified.changedResolutions,
    followUp:
      operation.mode === "application"
        ? [
            "Run npm ci in the exported directory",
            "Run npm run dev or npm run build",
          ]
        : [
            "Copy src into the consuming application and follow README.md",
            "Connect any documented navigation callbacks",
          ],
    limitations: [
      "Prototype UI with simulated local workflows",
      "Browser verification runs separately from export publication",
    ],
  };
}
