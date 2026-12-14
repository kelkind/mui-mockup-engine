import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { fork, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { canonicalContainment } from "./filesystem-paths.ts";
import { describeFailure } from "./system-errors.ts";
import { interactivePreviewEntry } from "./interactive-preview.ts";
import { currentGeneration } from "./generation.ts";
import type { GeneratedScreen } from "./generation-manifest.ts";
import type { MockupNode } from "./mockup.ts";
import { validateScreenSources } from "./mockup-types.ts";
import { CommandError } from "./npm.ts";
import { screenIdPattern, viteVersion } from "./render-config.ts";
import { packages, type Dependencies } from "./resolution.ts";
import { emitScreens, mapScreenSource } from "./screen-source.ts";
import { readWorkspacePins } from "./workspace-pins.ts";
import {
  installedPackage,
  assertCompilerSources,
  workspaceCompiler,
} from "./workspace-types.ts";

export type RenderSnapshot = Awaited<ReturnType<typeof currentGeneration>>;
const forwarded = new Set([
  "Box",
  "Stack",
  "Grid",
  "Container",
  "Paper",
  "Divider",
  "Typography",
  "Avatar",
  "Chip",
  "Badge",
  "Button",
  "IconButton",
  "TextField",
  "FormControl",
  "FormControlLabel",
  "AppBar",
  "Toolbar",
  "Link",
  "List",
  "ListItem",
  "ListItemButton",
  "Card",
  "CardHeader",
  "CardContent",
  "CardActions",
  "Dialog",
  "DialogTitle",
  "DialogContent",
  "DialogActions",
  "Alert",
  "Table",
  "TableContainer",
  "TableHead",
  "TableBody",
  "TableFooter",
  "TableRow",
  "TableCell",
]);

export function instrumentationCandidate(node: MockupNode): boolean {
  return forwarded.has(node.component) || node.component.startsWith("icon:");
}

export function selectRenderScreens(
  screens: readonly GeneratedScreen[],
  id?: string,
) {
  if (id === undefined) return [...screens];
  const match =
    screenIdPattern.test(id) && screens.find((screen) => screen.id === id);
  if (!match)
    throw new CommandError(
      "RENDER_SCREEN",
      `Unknown or invalid screen ID "${id}".`,
    );
  return [match];
}

export function previewEntry(
  screens: readonly Pick<GeneratedScreen, "id" | "exportName">[],
): string {
  const entries = screens
    .map(({ id, exportName }) => `  [${JSON.stringify(id)}, ${exportName}],`)
    .join("\n");
  return `import { useLayoutEffect, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { CssBaseline, ThemeProvider } from "@mui/material";
import { ${screens.map(({ exportName }) => exportName).join(", ")} } from "./generated/index";
import { theme } from "./theme";

const screens = new Map<string, ComponentType>([
${entries}
]);
const id = new URLSearchParams(window.location.search).get("screen") ?? ${JSON.stringify(screens[0].id)};
const Screen = screens.get(id);
const root = document.getElementById("root");
if (!Screen || !root) throw new Error("Requested screen is unavailable");

function Mounted() {
  useLayoutEffect(() => {
    document.documentElement.dataset.mockupReady = id;
  }, []);
  return null;
}

createRoot(root).render(
  <ThemeProvider theme={theme}>
    <CssBaseline />
    <Screen />
    <Mounted />
  </ThemeProvider>,
);
`;
}

const html = `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MUI mockup</title></head>
<body><div id="root"></div><script type="module" src="/src/preview.tsx"></script></body></html>
`;
async function previewFiles(
  workspace: string,
  snapshot: RenderSnapshot,
  screens: GeneratedScreen[],
  instrument: boolean,
) {
  const entry =
    snapshot.document.schemaVersion === 2
      ? interactivePreviewEntry(snapshot.document, screens)
      : previewEntry(screens);
  const sources = new Map(snapshot.sources);
  if (instrument) {
    const selected = new Set(screens.map(({ id }) => id));
    const variants = emitScreens(
      snapshot.document,
      instrumentationCandidate,
    ).filter((screen) => selected.has(screen.id));
    const mapped = variants.map((screen) => ({
      screen,
      source: screen.source,
      ranges: mapScreenSource(screen, screen.source),
    }));
    // The variant replaces only selected modules in the isolated snapshot.
    for (const screen of variants) sources.set(screen.file, screen.source);
    await validateScreenSources(workspace, snapshot.pins, mapped);
  }
  const src = join(workspace, "src");
  const preview = join(src, "preview.tsx");
  const compiler = workspaceCompiler(preview, ts.JsxEmit.ReactJSX);
  const files = new Map<string, string>([
    [preview, entry],
    [join(src, "theme.ts"), snapshot.themeSource],
    ...[...sources].map(
      ([path, text]) => [join(src, "generated", path), text] as const,
    ),
  ]);
  const program = compiler.program(files);
  assertCompilerSources(program, "RENDER_PREVIEW_TYPE");
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length)
    throw new CommandError(
      "RENDER_PREVIEW_TYPE",
      "Preview shell does not compile against the workspace dependencies.",
      diagnostics
        .map((error) =>
          ts.flattenDiagnosticMessageText(error.messageText, "\n"),
        )
        .join("\n"),
    );
  return new Map([
    ["index.html", html],
    ["src/preview.tsx", entry],
    ["src/theme.ts", snapshot.themeSource],
    ...[...sources].map(
      ([path, text]) => [`src/generated/${path}`, text] as const,
    ),
  ]);
}

export interface LocalPreview {
  url: string;
  close(): Promise<void>;
}

export async function startPreview(
  workspace: string,
  snapshot: RenderSnapshot,
  screens: GeneratedScreen[],
  instrument: boolean,
  signal?: AbortSignal,
): Promise<LocalPreview> {
  const pins = await readWorkspacePins(workspace, snapshot.pins);
  if (!pins.vite)
    throw new CommandError(
      "RENDER_SETUP_REQUIRED",
      "Run render setup, then regenerate the React source.",
    );
  let viteRoot: string;
  try {
    await Promise.all(
      packages.map((name) =>
        installedPackage(workspace, name, snapshot.pins[name]),
      ),
    );
    viteRoot = await installedPackage(workspace, "vite", viteVersion);
  } catch (error) {
    throw new CommandError(
      "RENDER_DEPENDENCIES",
      "Install the workspace's locked dependencies with restore.",
      String(error),
    );
  }
  const files = await previewFiles(workspace, snapshot, screens, instrument);
  // The snapshot uses the workspace's ancestor node_modules through normal
  // module resolution. Its root and served output remain inside this directory.
  const prefix = join(workspace, ".preview-");
  const temporary = await mkdtemp(prefix).catch((error) => {
    throw new CommandError(
      "RENDER_SERVER",
      "Unable to create the isolated Vite preview directory.",
      describeFailure(error, "mkdtemp", prefix),
    );
  });
  let worker: ChildProcess | undefined;
  let exit: Promise<void> | undefined;
  const close = async () => {
    try {
      if (
        worker &&
        exit &&
        worker.exitCode === null &&
        worker.signalCode === null
      ) {
        worker.kill("SIGTERM");
        const timeout = setTimeout(() => worker?.kill("SIGKILL"), 2000);
        try {
          await exit;
        } finally {
          clearTimeout(timeout);
        }
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  };
  try {
    signal?.throwIfAborted();
    await mkdir(join(temporary, "src", "generated", "screens"), {
      recursive: true,
    });
    await writeFile(
      join(temporary, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          jsx: "react-jsx",
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
        },
      }),
      { flag: "wx" },
    );
    await Promise.all(
      [...files].map(([path, text]) =>
        writeFile(join(temporary, path), text, { flag: "wx" }),
      ),
    );
    const entry = createRequire(join(workspace, "package.json")).resolve(
      "vite",
    );
    const vite = await canonicalContainment(viteRoot, entry);
    if (!vite.inside)
      throw new Error(
        `Vite resolved outside the workspace install: ${JSON.stringify(vite)}`,
      );
    const binary = fileURLToPath(
      new URL(
        import.meta.url.endsWith(".ts")
          ? "./preview-worker.ts"
          : "./preview-worker.js",
        import.meta.url,
      ),
    );
    const child = fork(binary, [temporary, vite.canonicalEntry], {
      cwd: temporary,
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { ...process.env, NODE_OPTIONS: "", NODE_PATH: "" },
    });
    worker = child;
    exit = new Promise<void>((done) => child.once("close", () => done()));
    const port = await new Promise<number>((ready, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Vite startup exceeded 60 seconds")),
        60_000,
      );
      const abort = () => reject(new Error("Preview startup interrupted"));
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      child.once("error", reject);
      child.once("exit", (code) =>
        reject(new Error(`Vite worker exited (${code ?? "signal"})`)),
      );
      child.once("message", (message: unknown) => {
        if (
          message &&
          typeof message === "object" &&
          "port" in message &&
          typeof message.port === "number" &&
          Number.isInteger(message.port) &&
          message.port > 0 &&
          message.port <= 65535
        )
          ready(message.port);
        else
          reject(
            new Error(
              message && typeof message === "object" && "error" in message
                ? String(message.error)
                : "Invalid Vite readiness response",
            ),
          );
      });
      void exit?.then(() => clearTimeout(timeout));
      // Keep the timer and abort listener scoped to startup, not to a foreground session.
      child.once("message", () => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
      });
      child.once("close", () => signal?.removeEventListener("abort", abort));
    });
    const url = `http://127.0.0.1:${port}/`;
    const timeout = AbortSignal.timeout(5000);
    const response = await fetch(url, {
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      redirect: "error",
    });
    if (!response.ok || !(await response.text()).includes('id="root"'))
      throw new Error("Preview readiness check failed");
    signal?.throwIfAborted();
    return { url, close };
  } catch (error) {
    let detail = describeFailure(error, "start preview", temporary);
    try {
      await close();
    } catch (cleanupError) {
      detail += `\n${describeFailure(cleanupError, "remove preview", temporary)}`;
    }
    throw new CommandError(
      "RENDER_SERVER",
      "Unable to build or start the isolated Vite preview.",
      detail,
    );
  }
}
