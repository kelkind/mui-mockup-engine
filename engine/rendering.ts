import { initialScreenState, selectedScenario } from "./interactions.ts";
import { orderedJson } from "./revision-json.ts";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { release } from "node:os";
import { join } from "node:path";
import {
  captureScreen,
  launchChromium,
  playwrightVersion,
  browserInstall,
  chromiumCached,
  RenderError,
} from "./browser-render.ts";
import { currentGeneration } from "./generation.ts";
import { hash, type GeneratedScreen } from "./generation-manifest.ts";
import { mockupNodes } from "./mockup.ts";
import { CommandError, type RunNpm } from "./npm.ts";
import {
  selectRenderScreens,
  startPreview,
  type RenderSnapshot,
} from "./preview.ts";
import { browserEnvironment, rendererVersion } from "./render-config.ts";
import {
  parseRenderManifest,
  pngDimensions,
  renderJson,
  renderManifest,
  renderPaths,
  renderKey,
  type RenderRecord,
} from "./render-manifest.ts";
import { setupRendering } from "./render-setup.ts";
import type { Dependencies } from "./resolution.ts";
import { readRegular, stat } from "./workspace-files.ts";

type Operation =
  | { action: "setup" | "inspect" }
  | {
      action: "render";
      screen?: string;
      scenario?: string;
      fullPage: boolean;
      instrument: boolean;
      signal?: AbortSignal;
    }
  | {
      action: "preview";
      screen: string;
      scenario?: string;
      signal: AbortSignal;
      report: (url: string) => void;
    };

async function artifacts(path: string) {
  const directory = await stat(path);
  if (directory && !directory.isDirectory())
    throw new CommandError(
      "RENDER_PATH",
      "Workspace renders must be a real directory.",
    );
  const entries = directory ? await readdir(path, { withFileTypes: true }) : [];
  const entry = entries.find(({ name }) => name === "manifest.json");
  let manifest: ReturnType<typeof parseRenderManifest> | undefined;
  let error: CommandError | undefined;
  let manifestHash: string | undefined;
  if (entry?.isFile()) {
    const bytes = await readRegular(join(path, entry.name));
    manifestHash = hash(bytes);
    try {
      manifest = parseRenderManifest(bytes);
    } catch (failure) {
      if (!(failure instanceof CommandError)) throw failure;
      error = failure;
    }
  } else if (entries.length)
    error = new CommandError(
      "RENDER_MANIFEST",
      "Rendering output contains files without a trusted manifest.",
    );

  const expected = new Map(
    manifest?.screens.flatMap(
      ({ screenshot, metadata }) =>
        [
          [screenshot.file, screenshot.hash],
          [metadata.file, metadata.hash],
        ] as const,
    ) ?? [],
  );
  const files = new Map<string, Buffer>();
  const unexpected: string[] = [];
  for (const item of entries) {
    if (item.name === "manifest.json" && item.isFile()) continue;
    if (item.name === "screens" && item.isDirectory() && manifest) {
      for (const file of await readdir(join(path, "screens"), {
        withFileTypes: true,
      })) {
        const name = `screens/${file.name}`;
        if (file.isFile() && expected.has(name))
          files.set(name, await readRegular(join(path, name)));
        else unexpected.push(name);
      }
    } else unexpected.push(item.name);
  }
  const actual = new Map(
    [...files].map(([name, value]) => [name, hash(value)]),
  );
  const missing = [...expected.keys()].filter((key) => !actual.has(key)).sort();
  const modified = [...actual]
    .filter(([key, digest]) => expected.get(key) !== digest)
    .map(([key]) => key)
    .sort();
  unexpected.sort();
  return {
    exists: Boolean(directory),
    manifest,
    files,
    missing,
    modified,
    unexpected,
    error,
    identity: hash(
      JSON.stringify([
        Boolean(directory),
        manifestHash,
        [...actual].sort(),
        unexpected,
      ]),
    ),
  };
}

function environment(browserVersion: string): RenderRecord["environment"] {
  return {
    renderer: rendererVersion,
    browser: "chromium",
    browserVersion,
    playwright: playwrightVersion,
    platform: process.platform,
    osRelease: release(),
    architecture: process.arch,
    ...browserEnvironment,
  };
}

function fingerprint(
  snapshot: RenderSnapshot,
  screen: GeneratedScreen,
  record: Pick<
    RenderRecord,
    "mode" | "instrumented" | "environment" | "scenarioId"
  >,
) {
  const spec = snapshot.document.screens.find(({ id }) => id === screen.id)!;
  return hash(
    JSON.stringify([
      snapshot.manifest.files[screen.file],
      snapshot.inputs.theme,
      snapshot.inputs.themeSource,
      snapshot.inputs.lockfile,
      screen.viewport,
      record.mode,
      record.instrumented,
      record.environment,
      record.instrumented ? orderedJson(spec.root) : null,
      ...(snapshot.document.schemaVersion === 2
        ? [
            record.scenarioId ?? null,
            hash(orderedJson(initialScreenState(spec, record.scenarioId))),
          ]
        : []),
    ]),
  );
}

async function inspect(
  workspace: string,
  readPins: () => Promise<Dependencies>,
  output: string,
  stage: string,
) {
  if (await stat(stage))
    return {
      status: "pending",
      screens: [],
      diagnostics: [
        {
          code: "RENDER_PENDING",
          message: "Rendering is active or interrupted.",
        },
      ],
    };
  const tree = await artifacts(output);
  let snapshot: RenderSnapshot | undefined;
  const diagnostics: { code: string; message: string }[] = [];
  if (tree.error)
    diagnostics.push({ code: tree.error.code, message: tree.error.message });
  if (tree.manifest) {
    try {
      snapshot = await currentGeneration(workspace, readPins);
    } catch (error) {
      diagnostics.push({
        code: error instanceof CommandError ? error.code : "RENDER_INPUTS",
        message: String(error),
      });
    }
  }
  const screens =
    tree.manifest?.screens.map((record) => {
      const screen = snapshot?.manifest.screens.find(
        ({ id }) => id === record.id,
      );
      const scenarioPresent =
        record.scenarioId === undefined ||
        Boolean(
          snapshot?.document.screens
            .find(({ id }) => id === record.id)
            ?.scenarios?.some(({ id }) => id === record.scenarioId),
        );
      const freshness =
        snapshot &&
        screen &&
        scenarioPresent &&
        fingerprint(snapshot, screen, {
          ...record,
          environment: environment(record.environment.browserVersion),
        }) === record.fingerprint
          ? "current"
          : "stale";
      return { ...record, freshness };
    }) ?? [];
  const uncaptured =
    snapshot?.manifest.screens
      .filter(
        ({ id }) =>
          !screens.some(
            (screen) => screen.id === id && screen.scenarioId === undefined,
          ),
      )
      .map(({ id }) => id) ?? [];
  const uncapturedScenarios =
    snapshot?.document.screens.flatMap((screen) =>
      (screen.scenarios ?? [])
        .filter(
          ({ id }) =>
            !screens.some(
              (item) => item.id === screen.id && item.scenarioId === id,
            ),
        )
        .map(({ id }) => ({ screenId: screen.id, scenarioId: id })),
    ) ?? [];
  const status = (await stat(stage))
    ? "pending"
    : tree.error || tree.unexpected.length
      ? "blocked"
      : !tree.manifest
        ? "missing"
        : tree.modified.length || tree.missing.length
          ? "damaged"
          : screens.some(({ freshness }) => freshness !== "current")
            ? "stale"
            : uncaptured.length
              ? "partial"
              : "current";
  return {
    status,
    screens,
    uncaptured,
    ...(snapshot?.document.schemaVersion === 2 ? { uncapturedScenarios } : {}),
    missingFiles: tree.missing,
    modifiedFiles: tree.modified,
    unexpectedFiles: tree.unexpected,
    diagnostics,
  };
}

const runtime = { startPreview, launchChromium, captureScreen };

export async function manageRendering(
  workspace: string,
  readPins: () => Promise<Dependencies>,
  npm: RunNpm,
  operation: Operation,
  browserRuntime = runtime,
) {
  const output = join(workspace, "renders");
  const stage = join(workspace, ".render-write");
  if (operation.action === "setup") {
    return {
      ...(await setupRendering(workspace, await readPins(), npm)),
      browserInstall,
      browser: (await chromiumCached()) ? "cached" : "install-required",
    };
  }
  if (operation.action === "inspect")
    return inspect(workspace, readPins, output, stage);
  if (operation.action === "preview") {
    const snapshot = await currentGeneration(workspace, readPins);
    const screens = selectRenderScreens(
      snapshot.manifest.screens,
      operation.screen,
    );
    const spec = snapshot.document.screens.find(
      ({ id }) => id === screens[0].id,
    )!;
    selectedScenario(spec, operation.scenario);
    const preview = await browserRuntime.startPreview(
      workspace,
      snapshot,
      snapshot.document.schemaVersion === 2
        ? snapshot.manifest.screens
        : screens,
      false,
      operation.signal,
    );
    try {
      operation.signal.throwIfAborted();
      if (
        (await currentGeneration(workspace, readPins)).manifest.integrity !==
        snapshot.manifest.integrity
      ) {
        throw new CommandError(
          "RENDER_CHANGED",
          "Preview inputs changed during startup.",
        );
      }
      const url = new URL(preview.url);
      url.searchParams.set("screen", operation.screen);
      if (operation.scenario !== undefined)
        url.searchParams.set("scenario", operation.scenario);
      operation.report(url.href);
      await new Promise<void>((done) => {
        if (operation.signal.aborted) done();
        else
          operation.signal.addEventListener("abort", () => done(), {
            once: true,
          });
      });
    } finally {
      await preview.close();
    }
    return;
  }
  if (operation.action !== "render")
    throw new CommandError("USAGE", "Unknown rendering operation.");
  try {
    await mkdir(stage);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new CommandError(
        "RENDER_PENDING",
        "Rendering is active or interrupted. See recovery instructions.",
      );
    throw error;
  }
  let keep = false;
  const candidate = join(stage, "candidate");
  const previous = join(stage, "previous");
  try {
    operation.signal?.throwIfAborted();
    const old = await artifacts(output);
    if (old.error) throw old.error;
    if (old.unexpected.length || old.modified.length) {
      throw new CommandError(
        "RENDER_ARTIFACTS",
        "Move modified or untracked rendering files aside before rendering.",
        [...old.unexpected, ...old.modified].join("\n"),
      );
    }
    const snapshot = await currentGeneration(workspace, readPins);
    const screens = selectRenderScreens(
      snapshot.manifest.screens,
      operation.screen,
    );
    if (operation.scenario !== undefined) {
      if (!operation.screen)
        throw new CommandError(
          "RENDER_SCENARIO",
          "Choose a screen when rendering a named scenario.",
        );
      selectedScenario(
        snapshot.document.screens.find(({ id }) => id === operation.screen)!,
        operation.scenario,
      );
    }
    const records = new Map(
      old.manifest?.screens.map((record) => [
        renderKey(record.id, record.scenarioId),
        record,
      ]) ?? [],
    );
    const files = new Map(old.files);
    const locations = [...mockupNodes(snapshot.document)];
    const preview = await browserRuntime.startPreview(
      workspace,
      snapshot,
      screens,
      operation.instrument,
      operation.signal,
    );
    try {
      const browser = await browserRuntime.launchChromium();
      const stop = () => {
        void browser.close().catch(() => undefined);
      };
      operation.signal?.addEventListener("abort", stop, { once: true });
      try {
        operation.signal?.throwIfAborted();
        const browserConfig = environment(browser.version());
        for (const screen of screens) {
          operation.signal?.throwIfAborted();
          const index = snapshot.document.screens.findIndex(
            ({ id }) => id === screen.id,
          );
          const found = locations.filter(({ path }) =>
            path.startsWith(`/screens/${index}/root`),
          );
          let capture: Awaited<ReturnType<typeof captureScreen>>;
          try {
            capture = await browserRuntime.captureScreen(
              browser,
              preview.url,
              screen,
              operation,
              found,
            );
          } catch (error) {
            if (error instanceof CommandError) throw error;
            throw new RenderError(
              "RENDER_CAPTURE",
              `Unable to capture screen "${screen.id}".`,
              [],
              String(error),
            );
          }
          const dimensions = pngDimensions(capture.png);
          if (
            operation.fullPage
              ? dimensions.width < screen.viewport.width ||
                dimensions.height < screen.viewport.height
              : dimensions.width !== screen.viewport.width ||
                dimensions.height !== screen.viewport.height
          ) {
            throw new CommandError(
              "RENDER_PNG",
              `Screenshot dimensions do not match screen "${screen.id}".`,
            );
          }
          const scenarioId = operation.scenario;
          const initialStateHash =
            snapshot.document.schemaVersion === 2
              ? hash(
                  orderedJson(
                    initialScreenState(
                      snapshot.document.screens[index],
                      scenarioId,
                    ),
                  ),
                )
              : undefined;
          const paths = renderPaths(screen.id, scenarioId);
          const metadata = Buffer.from(
            renderJson({
              schemaVersion: 1,
              screenId: screen.id,
              scenarioId,
              initialStateHash,
              geometry: capture.geometry,
              diagnostics: capture.diagnostics,
            }),
          );
          const summary = {
            warnings: capture.diagnostics.filter(
              ({ severity }) => severity === "warning",
            ).length,
            codes: [
              ...new Set(capture.diagnostics.map(({ code }) => code)),
            ].sort(),
          };
          const mode = operation.fullPage
            ? ("full-page" as const)
            : ("viewport" as const);
          const settings = {
            mode,
            instrumented: operation.instrument,
            environment: browserConfig,
            scenarioId,
          };
          records.set(renderKey(screen.id, scenarioId), {
            id: screen.id,
            initialStateHash,
            source: snapshot.manifest.files[screen.file],
            generation: snapshot.manifest.integrity,
            theme: snapshot.inputs.theme,
            lockfile: snapshot.inputs.lockfile,
            viewport: screen.viewport,
            ...settings,
            fingerprint: fingerprint(snapshot, screen, settings),
            screenshot: {
              file: paths.screenshot,
              hash: hash(capture.png),
              ...dimensions,
            },
            metadata: { file: paths.metadata, hash: hash(metadata) },
            diagnostics: summary,
          });
          files.set(paths.screenshot, capture.png);
          files.set(paths.metadata, metadata);
        }
      } finally {
        operation.signal?.removeEventListener("abort", stop);
        await browser.close();
      }
    } finally {
      await preview.close();
    }

    await mkdir(join(candidate, "screens"), { recursive: true });
    const manifest = renderManifest([...records.values()]);
    const bytes = Buffer.from(renderJson(manifest));
    parseRenderManifest(bytes);
    await Promise.all(
      [...files, ["manifest.json", bytes] as const].map(([path, data]) =>
        writeFile(join(candidate, path), data, { flag: "wx" }),
      ),
    );
    async function confirm() {
      if (operation.action === "render") operation.signal?.throwIfAborted();
      let current: RenderSnapshot;
      try {
        current = await currentGeneration(workspace, readPins);
      } catch (error) {
        throw new CommandError(
          "RENDER_CHANGED",
          "Rendering inputs changed during capture.",
          String(error),
        );
      }
      if (current.manifest.integrity !== snapshot.manifest.integrity)
        throw new CommandError(
          "RENDER_CHANGED",
          "Rendering inputs changed during capture.",
        );
    }
    if ((await artifacts(output)).identity !== old.identity)
      throw new CommandError(
        "RENDER_CHANGED",
        "Rendering output changed during capture.",
      );
    await confirm();
    let saved = false;
    let published = false;
    try {
      if (old.exists) {
        await rename(output, previous);
        saved = true;
      }
      await rename(candidate, output);
      published = true;
      await confirm();
    } catch (failure) {
      try {
        if (published) await rename(output, candidate);
        if (saved) await rename(previous, output);
      } catch (rollback) {
        keep = true;
        throw new CommandError(
          "RENDER_RECOVERY",
          "Publishing rollback failed. Keep staging files and follow recovery instructions.",
          String(rollback),
        );
      }
      throw failure;
    }
    return {
      status: "rendered",
      manifest: "renders/manifest.json",
      screens: screens.map(
        ({ id }) => records.get(renderKey(id, operation.scenario))!,
      ),
    };
  } finally {
    if (!keep) await rm(stage, { recursive: true, force: true });
  }
}
