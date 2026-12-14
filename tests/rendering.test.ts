import { readRevisionState } from "../engine/revision-store.ts";
import { spawnSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import {
  allowPreviewRequest,
  captureScreen,
  consoleDiagnostic,
  RenderError,
  screenshotOptions,
} from "../engine/browser-render.ts";
import type { GeneratedScreen } from "../engine/generation-manifest.ts";
import { CommandError, type RunNpm } from "../engine/npm.ts";
import {
  instrumentationCandidate,
  previewEntry,
  selectRenderScreens,
} from "../engine/preview.ts";
import { viteVersion } from "../engine/render-config.ts";
import {
  parseRenderManifest,
  pngDimensions,
} from "../engine/render-manifest.ts";
import { manageRendering } from "../engine/rendering.ts";
import { renderingPackage, setupRendering } from "../engine/render-setup.ts";
import type { Dependencies } from "../engine/resolution.ts";
import { Workspaces } from "../engine/workspaces.ts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { withMockLink } from "./mock-link.ts";
import { fakeNpm, installComponentFixtures } from "./fixtures.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat) };
});

let root: string;
let project: string;
let workspaces: Workspaces;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "render-unit-"));
  project = join(root, "demo");
  workspaces = new Workspaces(root, fakeNpm());
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const doc = {
  schemaVersion: 1,
  id: "demo",
  name: "Demo",
  screens: ["first", "second"].map((id) => ({
    id,
    name: id,
    viewport: { width: 640, height: 480 },
    root: { id: id + "-button", component: "Button", children: [id] },
  })),
};

async function initialize() {
  const workspace = await workspaces.init("demo");
  await installComponentFixtures(project, workspace.dependencies);
  return workspace.dependencies;
}

function stagedNpm(fail = false): RunNpm {
  return async (args, cwd) => {
    if (!cwd || !cwd.startsWith(join(project, ".render-setup")))
      throw new Error("Expected isolated provisioning");
    if (args[0] === "install") {
      expect(args).toContain("--package-lock-only");
      expect(args).toContain("--strict-peer-deps");
      expect(args).toContain("--engine-strict");
      const file = join(cwd, "package-lock.json");
      const lock = JSON.parse(await readFile(file, "utf8"));
      lock.packages[""].devDependencies.vite = viteVersion;
      lock.packages["node_modules/vite"] = { version: viteVersion };
      await writeFile(file, JSON.stringify(lock));
    } else if (args[0] === "ci") {
      if (fail) throw new CommandError("NPM_ERROR", "Mock installation failed");
      await cp(join(project, "node_modules"), join(cwd, "node_modules"), {
        recursive: true,
      });
      await mkdir(join(cwd, "node_modules", "vite"));
      await writeFile(
        join(cwd, "node_modules", "vite", "package.json"),
        JSON.stringify({ name: "vite", version: viteVersion }),
      );
    } else throw new Error("Unexpected npm command");
    return "";
  };
}

test("adds only pinned Vite and keeps prior dependency resolutions", async () => {
  const pins = await initialize();
  const before = JSON.parse(
    await readFile(join(project, "package.json"), "utf8"),
  );
  expect(
    JSON.parse(renderingPackage(Buffer.from(JSON.stringify(before)))),
  ).toEqual({
    ...before,
    devDependencies: { ...before.devDependencies, vite: viteVersion },
  });
  expect(await setupRendering(project, pins, stagedNpm())).toMatchObject({
    status: "provisioned",
    changedResolutions: [],
  });
  expect((await workspaces.inspect("demo")).dependencies).toEqual(pins);
  expect(await setupRendering(project, pins, stagedNpm())).toMatchObject({
    status: "current",
  });
});

test("failed npm provisioning preserves live dependency files and removes staging", async () => {
  const pins = await initialize();
  const files = [
    "package.json",
    "package-lock.json",
    "node_modules/@mui/material/package.json",
  ];
  const snapshot = () =>
    Promise.all(files.map((file) => readFile(join(project, file))));
  const before = await snapshot();
  await expect(
    setupRendering(project, pins, stagedNpm(true)),
  ).rejects.toMatchObject({ code: "NPM_ERROR" });
  expect(await snapshot()).toEqual(before);
  expect(await readdir(project)).not.toContain(".render-setup");
});

test("preview shell selects stable IDs and applies one theme without extra visible controls", () => {
  const screen = { id: "first", exportName: "FirstScreen" };
  const source = previewEntry([screen]);
  expect(source).toContain('["first", FirstScreen]');
  expect(source).toContain("<ThemeProvider theme={theme}>");
  expect(source).toContain("<CssBaseline />");
  expect(source).toContain("dataset.mockupReady = id");
  expect(() => selectRenderScreens([], "../first")).toThrowError(
    expect.objectContaining({ code: "RENDER_SCREEN" }),
  );
  expect(instrumentationCandidate({ id: "action", component: "Button" })).toBe(
    true,
  );
  expect(
    instrumentationCandidate({ id: "tooltip", component: "Tooltip" }),
  ).toBe(false);
});

test("classifies console and external-resource diagnostics and pins screenshot behavior", () => {
  const origin = "http://127.0.0.1:32100";
  expect(allowPreviewRequest(origin + "/assets/index.js", origin)).toBe(true);
  for (const url of [
    "https://example.com/image.png",
    "http://localhost:32100/",
    "http://127.0.0.1:32101/",
    "file:///tmp/test",
  ]) {
    expect(allowPreviewRequest(url, origin)).toBe(false);
  }
  expect(consoleDiagnostic("error", "Uncaught error")?.severity).toBe("error");
  expect(consoleDiagnostic("warning", "MUI: Warning")?.severity).toBe(
    "warning",
  );
  expect(
    consoleDiagnostic(
      "error",
      "violates the following Content Security Policy directive",
    )?.code,
  ).toBe("BLOCKED_RESOURCE");
  expect(screenshotOptions(true)).toMatchObject({
    type: "png",
    fullPage: true,
    animations: "disabled",
    caret: "hide",
  });
  expect(() => pngDimensions(Buffer.from("not a PNG"))).toThrowError(
    expect.objectContaining({ code: "RENDER_PNG" }),
  );
});

test("readiness failure closes the browser context and reports the failing screen", async () => {
  const close = vi.fn(async () => {});
  const page = {
    goto: vi.fn(async () => ({ ok: () => true })),
    on: vi.fn(),
    waitForFunction: vi.fn(async () => {
      throw new Error("missing mounted marker");
    }),
  };
  const browser = {
    newContext: vi.fn(async () => ({
      close,
      route: vi.fn(async () => {}),
      newPage: async () => page,
    })),
  } as unknown as Browser;
  await expect(
    captureScreen(
      browser,
      "http://127.0.0.1:1",
      {
        id: "first",
        file: "screen-first.tsx",
        exportName: "FirstScreen",
        viewport: { width: 640, height: 480 },
        ranges: [],
      },
      { fullPage: false, instrument: false },
      [],
    ),
  ).rejects.toMatchObject({
    code: "RENDER_READY",
    message: expect.stringContaining("first"),
  });
  expect(close).toHaveBeenCalledOnce();
  expect(browser.newContext).toHaveBeenCalledWith(
    expect.objectContaining({
      deviceScaleFactor: 1,
      timezoneId: "UTC",
      serviceWorkers: "block",
    }),
  );
});

function png(width: number, height: number) {
  const bytes = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function mockedBrowser() {
  const closeServer = vi.fn(async () => {});
  const closeBrowser = vi.fn(async () => {});
  const runtime = {
    startPreview: vi.fn(async () => ({
      url: "http://127.0.0.1:32100/",
      close: closeServer,
    })),
    launchChromium: vi.fn(
      async () =>
        ({ version: () => "151.0", close: closeBrowser }) as unknown as Browser,
    ),
    captureScreen: vi.fn(
      async (_browser: Browser, _url: string, screen: GeneratedScreen) => ({
        png: png(screen.viewport.width, screen.viewport.height),
        diagnostics: [
          {
            severity: "warning" as const,
            code: "OVERFLOW_Y",
            message: "Example overflow",
          },
        ],
        geometry: [
          {
            screenId: screen.id,
            nodeId: screen.id + "-button",
            component: "Button",
            status: "measured" as const,
            matches: [{ x: 0, y: 0, width: 60, height: 30, visible: true }],
          },
        ],
      }),
    ),
  };
  return { runtime, closeServer, closeBrowser };
}

async function renderingFixture() {
  const pins: Dependencies = await initialize();
  const file = join(root, "fixture.json");
  await writeFile(file, JSON.stringify(doc));
  await workspaces.spec("demo", { action: "create", file });
  await workspaces.generation("demo", { action: "generate", force: false });
  const mock = mockedBrowser();
  const render = (screen?: string) =>
    manageRendering(
      project,
      async () => pins,
      fakeNpm(),
      {
        action: "render",
        screen,
        fullPage: false,
        instrument: true,
      },
      mock.runtime,
    );
  const inspect = () => workspaces.rendering("demo", { action: "inspect" });
  return { render, inspect, ...mock };
}

test("renders all or one screen, validates output integrity, and preserves unrelated captures and authoritative inputs", async () => {
  const { render, inspect, closeServer, closeBrowser, runtime } =
    await renderingFixture();
  const authority = [
    "package.json",
    "package-lock.json",
    "theme.json",
    "src/theme.ts",
    "spec/mockup.json",
    "workspace.json",
  ];
  const snapshot = () =>
    Promise.all(authority.map((file) => readFile(join(project, file))));
  const before = await snapshot();
  await render();
  expect(runtime.captureScreen).toHaveBeenCalledTimes(2);
  const output = join(project, "renders");
  const manifest = parseRenderManifest(
    await readFile(join(output, "manifest.json")),
  );
  expect(manifest.screens).toHaveLength(2);
  const metadata = JSON.parse(
    await readFile(join(output, manifest.screens[0].metadata.file), "utf8"),
  );
  expect(metadata.geometry[0]).toMatchObject({
    status: "measured",
    nodeId: "first-button",
  });
  expect(metadata.diagnostics[0].code).toBe("OVERFLOW_Y");
  const retained = await readFile(
    join(output, manifest.screens[1].metadata.file),
  );
  runtime.captureScreen.mockClear();
  await render("first");
  expect(runtime.captureScreen).toHaveBeenCalledTimes(1);
  expect(
    await readFile(join(output, manifest.screens[1].metadata.file)),
  ).toEqual(retained);
  expect(await inspect()).toMatchObject({ status: "current" });
  expect(await snapshot()).toEqual(before);
  expect(closeBrowser).toHaveBeenCalledTimes(2);
  expect(closeServer).toHaveBeenCalledTimes(2);

  await rm(join(output, manifest.screens[1].metadata.file));
  await writeFile(join(output, manifest.screens[0].screenshot.file), "edited");
  expect(await inspect()).toMatchObject({
    status: "damaged",
    missingFiles: [manifest.screens[1].metadata.file],
    modifiedFiles: [manifest.screens[0].screenshot.file],
  });
  await expect(render()).rejects.toMatchObject({ code: "RENDER_ARTIFACTS" });
});

test("freshness is per screen after regeneration", async () => {
  const { render, inspect } = await renderingFixture();
  await render();
  const patch = join(root, "change-second.json");
  await writeFile(
    patch,
    JSON.stringify({
      schemaVersion: 1,
      baseRevision: (await readRevisionState(project)).record!.id,
      description: "Update the second screen",
      operations: [
        { op: "setText", nodeId: "second-button", index: 0, text: "Changed" },
      ],
    }),
  );
  await workspaces.revision("demo", { action: "apply", file: patch });
  expect(await inspect()).toMatchObject({ status: "stale" });
  await workspaces.generation("demo", { action: "generate", force: false });
  expect(await inspect()).toMatchObject({
    status: "stale",
    screens: [
      expect.objectContaining({ id: "first", freshness: "current" }),
      expect.objectContaining({ id: "second", freshness: "stale" }),
    ],
  });
});

test("browser startup failure and changed inputs preserve the prior render and close the server", async () => {
  const { render, runtime, closeServer } = await renderingFixture();
  await render();
  const file = join(project, "renders", "manifest.json");
  const original = await readFile(file);
  runtime.launchChromium.mockRejectedValueOnce(
    new RenderError("RENDER_BROWSER", "Chromium missing"),
  );
  await expect(render("first")).rejects.toMatchObject({
    code: "RENDER_BROWSER",
  });
  expect(closeServer).toHaveBeenCalledTimes(2);
  expect(await readFile(file)).toEqual(original);
  const spec = join(project, "spec", "mockup.json");
  runtime.captureScreen.mockImplementationOnce(async () => {
    await writeFile(spec, JSON.stringify(doc) + "\n");
    return { png: png(640, 480), diagnostics: [], geometry: [] };
  });
  await expect(render("first")).rejects.toMatchObject({
    code: "RENDER_CHANGED",
  });
  expect(await readFile(file)).toEqual(original);
  expect(await readdir(project)).not.toContain(".render-write");
});

test("blocks untracked artifacts, detects interruption, and permits recovery without deleting user files", async () => {
  const { render, inspect } = await renderingFixture();
  await render();
  const output = join(project, "renders");
  const stage = join(project, ".render-write");
  const file = join(output, "user.txt");
  await writeFile(file, "mine");
  expect(await inspect()).toMatchObject({
    status: "blocked",
    unexpectedFiles: ["user.txt"],
  });
  await expect(render()).rejects.toMatchObject({ code: "RENDER_ARTIFACTS" });
  expect(await readFile(file, "utf8")).toBe("mine");
  await rm(file);
  await mkdir(stage);
  await rename(output, join(stage, "previous"));
  expect(await inspect()).toMatchObject({ status: "pending" });
  await expect(render()).rejects.toMatchObject({ code: "RENDER_PENDING" });
  await rename(join(stage, "previous"), output);
  await rm(stage, { recursive: true });
  expect(await inspect()).toMatchObject({ status: "current" });
});

test("rejects symlinked rendering roots and reports unsupported manifests", async () => {
  const { render, inspect } = await renderingFixture();
  const output = join(project, "renders");
  const outside = join(root, "outside");
  await mkdir(outside);
  await withMockLink(output, async () => {
    await expect(render()).rejects.toMatchObject({ code: "RENDER_PATH" });
  });
  expect(await readdir(outside)).toEqual([]);
  await render();
  await writeFile(join(output, "manifest.json"), '{"schemaVersion":2}');
  expect(await inspect()).toMatchObject({
    status: "blocked",
    diagnostics: [expect.objectContaining({ code: "RENDER_MANIFEST_VERSION" })],
  });
});

test("render CLI emits structured JSON or input errors", async () => {
  await initialize();
  const cli = fileURLToPath(new URL("../engine/cli.ts", import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      env: { ...process.env, MUI_WORKSPACES_DIR: root },
    });
  const inspection = run("render", "inspect", "demo");
  expect(inspection.status, inspection.stderr).toBe(0);
  expect(JSON.parse(inspection.stdout)).toMatchObject({ status: "missing" });
  const invalid = run("render", "demo", "--screen");
  expect(invalid.status).toBe(2);
  expect(JSON.parse(invalid.stderr)).toMatchObject({
    error: { code: "USAGE" },
  });
});

test("setup invalidates already generated artifacts through manifest and lockfile hashes", async () => {
  await renderingFixture();
  const pins = (await workspaces.inspect("demo")).dependencies;
  await setupRendering(project, pins, stagedNpm());
  expect(
    await workspaces.generation("demo", { action: "inspect" }),
  ).toMatchObject({
    status: "stale",
    staleInputs: expect.arrayContaining(["lockfile", "packageManifest"]),
  });
});
