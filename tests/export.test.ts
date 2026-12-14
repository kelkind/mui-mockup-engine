import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { withMockLink } from "./mock-link.ts";
import { publishExport, verifyDestination } from "../engine/export-files.ts";
import {
  auditExportSources,
  auditPortableAssets,
} from "../engine/export-verify.ts";
import { CommandError, type RunNpm } from "../engine/npm.ts";
import { Workspaces } from "../engine/workspaces.ts";
import { fakeNpm, installComponentFixtures } from "./fixtures.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat) };
});

let root: string;
let workspaceRoot: string;
let project: string;
let workspaces: Workspaces;
let calls: string[];
let npm: RunNpm;
let failCi: boolean;
let failTypecheck: boolean;
let failBuild: boolean;
let changeDuringValidation: (() => Promise<void>) | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "mui-export-unit-"));
  workspaceRoot = join(root, "workspaces");
  project = join(workspaceRoot, "demo");
  calls = [];
  failCi = failTypecheck = failBuild = false;
  changeDuringValidation = undefined;
  const initialization = fakeNpm();
  npm = vi.fn(async (args, scratch) => {
    if (!scratch || !scratch.includes("mui-export-check-"))
      return initialization(args, scratch);
    calls.push(scratch);
    expect(args).toContain("--strict-peer-deps");
    expect(args).toContain("--engine-strict");
    const manifest = JSON.parse(
      await readFile(join(scratch, "package.json"), "utf8"),
    );
    if (args[0] === "install") {
      expect(args).toContain("--package-lock-only");
      const file = join(scratch, "package-lock.json");
      const lock = JSON.parse(await readFile(file, "utf8"));
      lock.name = manifest.name;
      lock.version = manifest.version;
      lock.packages[""] = {
        name: manifest.name,
        version: manifest.version,
        dependencies: manifest.dependencies,
        devDependencies: manifest.devDependencies,
      };
      Object.assign(lock.packages, {
        "node_modules/typescript": {
          version: manifest.devDependencies.typescript,
        },
        "node_modules/vite": { version: manifest.devDependencies.vite },
      });
      lock.packages["node_modules/@mui/material"].peerDependencies = {
        react: "^18.0.0 || ^19.0.0",
      };
      await writeFile(file, JSON.stringify(lock, null, 2) + "\n");
    } else if (args[0] === "ci") {
      if (failCi) throw new CommandError("NPM_ERROR", "Cache miss");
      for (const [name, version] of Object.entries({
        ...manifest.dependencies,
        ...manifest.devDependencies,
      })) {
        const pkg = join(scratch, "node_modules", name);
        await mkdir(pkg, { recursive: true });
        await writeFile(
          join(pkg, "package.json"),
          JSON.stringify({ name, version }),
        );
      }
      for (const [path, text] of [
        [
          "typescript/bin/tsc",
          failTypecheck
            ? 'console.error("Invalid exported TypeScript"); process.exitCode = 1;'
            : 'require("node:fs").accessSync("tsconfig.json");',
        ],
        [
          "vite/bin/vite.js",
          failBuild
            ? 'console.error("Build rejected"); process.exitCode = 1;'
            : 'const fs = require("node:fs"); fs.mkdirSync("dist"); fs.copyFileSync("index.html", "dist/index.html");',
        ],
      ]) {
        const bin = join(scratch, "node_modules", path);
        await mkdir(dirname(bin), { recursive: true });
        await writeFile(bin, text);
      }
      await changeDuringValidation?.();
    } else throw new Error("Unexpected export npm operation");
    return "";
  });
  workspaces = new Workspaces(workspaceRoot, npm);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function fixture(interactive = true) {
  const workspace = await workspaces.init("demo");
  await installComponentFixtures(project, workspace.dependencies);
  const document = {
    schemaVersion: interactive ? 2 : 1,
    id: "demo",
    name: "Demo",
    screens: [
      {
        id: "first",
        name: "First",
        viewport: { width: 640, height: 480 },
        ...(interactive
          ? {
              state: [{ id: "blocked", type: "boolean", initial: false }],
              scenarios: [
                {
                  id: "blocked",
                  name: "Blocked",
                  overrides: { blocked: true },
                },
              ],
            }
          : {}),
        root: {
          id: "button",
          component: "Button",
          props: { variant: "contained" },
          children: ["Next"],
          ...(interactive
            ? {
                bindings: { disabled: { state: "blocked" } },
                events: { onClick: [{ action: "navigate", screen: "second" }] },
              }
            : {}),
        },
      },
      {
        id: "second",
        name: "Second",
        viewport: { width: 640, height: 480 },
        root: { id: "message", component: "Button", children: ["Done"] },
      },
    ],
  };
  const file = join(root, "document.json");
  await writeFile(file, JSON.stringify(document));
  await workspaces.spec("demo", { action: "create", file });
  await workspaces.generation("demo", { action: "generate", force: false });
  return workspace;
}

async function snapshot(directory: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      for (const [name, value] of Object.entries(await snapshot(path)))
        result[`${entry.name}/${name}`] = value;
    else result[entry.name] = await readFile(path, "utf8");
  }
  return result;
}

test("plans application and component exports without npm or persistent writes", async () => {
  const workspace = await fixture();
  const before = await snapshot(root);
  vi.mocked(npm).mockClear();
  const app = await workspaces.export("demo", {
    action: "preview",
    mode: "application",
    entryScreen: "second",
  });
  expect(app).toMatchObject({
    status: "eligible",
    entryScreen: "second",
    dependencies: { react: workspace.dependencies.react },
    screens: [
      expect.objectContaining({ id: "first" }),
      expect.objectContaining({ id: "second" }),
    ],
    outputFiles: expect.arrayContaining([
      "src/App.tsx",
      "package-lock.json",
      "src/screens/screen-first.tsx",
    ]),
    validation: { workspace: "passed", independentInstall: "pending" },
  });
  const all = await workspaces.export("demo", {
    action: "preview",
    mode: "components",
  });
  expect(all.screens).toHaveLength(2);
  const one = await workspaces.export("demo", {
    action: "preview",
    mode: "components",
    screen: "first",
  });
  expect(one).toMatchObject({
    entryScreen: null,
    screens: [
      expect.objectContaining({
        id: "first",
        navigation: expect.objectContaining({
          callback: "onNavigate",
          requiredForNavigation: true,
          targets: ["second"],
        }),
      }),
    ],
  });
  expect(one.outputFiles).not.toContain("src/screens/screen-second.tsx");
  expect(npm).not.toHaveBeenCalled();
  expect(await snapshot(root)).toEqual(before);
});

test("publishes deterministic standalone files that preserve native source, theme and pins", async () => {
  const workspace = await fixture();
  const original = await snapshot(project);
  const first = join(root, "first-app");
  const second = join(root, "second-app");
  const result = await workspaces.export("demo", {
    action: "write",
    mode: "application",
    output: first,
  });
  expect(result).toMatchObject({
    status: "exported",
    entryScreen: "first",
    validation: {
      dependencyInstall: "passed",
      typecheck: "passed",
      productionBuild: "passed",
      browser: "not-run",
    },
    changedTransitiveResolutions: [],
  });
  await workspaces.export("demo", {
    action: "write",
    mode: "application",
    output: second,
  });
  const files = await snapshot(first);
  expect(await snapshot(second)).toEqual(files);
  expect(await readdir(first)).not.toContain("node_modules");
  expect(await readdir(first)).not.toContain("dist");
  expect(await readdir(first)).not.toContain(".export-pending");
  expect(files["src/screens/screen-first.tsx"]).toBe(
    original["src/generated/screens/screen-first.tsx"],
  );
  expect(files["src/theme.ts"]).toBe(original["src/theme.ts"]);
  expect(files["src/App.tsx"]).toContain("onNavigate={onNavigate}");
  expect(files["src/App.tsx"]).toContain("key={view.mount}");
  expect(files["src/App.tsx"]).not.toMatch(
    /data-mockup-id|mockupReady|URLSearchParams|scenario/,
  );
  const manifest = JSON.parse(files["package.json"]);
  expect({
    ...manifest.dependencies,
    "@types/react": manifest.devDependencies["@types/react"],
    "@types/react-dom": manifest.devDependencies["@types/react-dom"],
  }).toEqual(workspace.dependencies);
  expect(manifest.devDependencies).toMatchObject({
    vite: "8.4.2",
    typescript: "5.9.3",
  });
  expect(files["package-lock.json"]).not.toMatch(
    /node_modules\/(playwright|ajv|mui-mockup-engine)"/,
  );
  expect(files["README.md"]).toContain("npm ci");
  expect(await snapshot(project)).toEqual(original);
  for (const scratch of calls)
    await expect(readdir(scratch)).rejects.toMatchObject({ code: "ENOENT" });
});

test("exports static screens using the selected initial screen without navigation hooks", async () => {
  await fixture(false);
  const output = join(root, "static-app");
  await workspaces.export("demo", {
    action: "write",
    mode: "application",
    entryScreen: "second",
    output,
  });
  const app = await readFile(join(output, "src", "App.tsx"), "utf8");
  expect(app).toContain("<SecondScreen />");
  expect(app).not.toMatch(/useState|onNavigate/);
});

test("exports a single independently consumable screen and its integration contract", async () => {
  await fixture();
  const output = join(root, "selected");
  const result = await workspaces.export("demo", {
    action: "write",
    mode: "components",
    output,
    screen: "first",
  });
  expect(result).toMatchObject({
    status: "exported",
    validation: { buildTarget: "independent-component-harness" },
  });
  const files = await snapshot(output);
  expect(files["src/main.tsx"]).toBeUndefined();
  expect(files["package-lock.json"]).toBeUndefined();
  expect(files["src/screens/screen-second.tsx"]).toBeUndefined();
  expect(files["src/index.ts"]).toContain('from "./screens/screen-first"');
  expect(files["src/index.ts"]).toContain(
    'export { theme, themeOptions } from "./theme"',
  );
  const manifest = JSON.parse(files["dependencies.json"]);
  expect(manifest.developmentDependencies).not.toHaveProperty("vite");
  expect(manifest.peerRequirements["@mui/material"]).toEqual({
    ranges: { react: "^18.0.0 || ^19.0.0" },
    optional: [],
  });
  expect(manifest.screens[0]).toMatchObject({
    initialState: [{ id: "blocked", type: "boolean", initial: false }],
    navigation: {
      callback: "onNavigate",
      type: "(screenId: string) => void",
      targets: ["second"],
    },
  });
  expect(files["README.md"]).toContain("onNavigate={navigateInHost}");
});

test("protects existing destinations, managed paths, traversal, and symlinked parents", async () => {
  await fixture();
  const outside = join(root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "keep"), "keep me");
  await expect(
    workspaces.export("demo", {
      action: "write",
      mode: "application",
      output: outside,
    }),
  ).rejects.toMatchObject({ code: "EXPORT_EXISTS" });
  expect(await readFile(join(outside, "keep"), "utf8")).toBe("keep me");
  await expect(
    verifyDestination(join(project, "unrelated"), workspaceRoot),
  ).rejects.toMatchObject({ code: "EXPORT_PATH" });
  await expect(
    verifyDestination(root + "/outside/../traversed", workspaceRoot),
  ).rejects.toMatchObject({ code: "EXPORT_PATH" });
  const symlinked = join(root, "linked");
  await withMockLink(symlinked, async () => {
    await expect(
      verifyDestination(join(symlinked, "new"), workspaceRoot),
    ).rejects.toMatchObject({ code: "EXPORT_PATH" });
    await expect(
      verifyDestination(symlinked, workspaceRoot),
    ).rejects.toMatchObject({ code: "EXPORT_EXISTS" });
  });
  expect(await readdir(outside)).toEqual(["keep"]);
});

test("rejects unknown or mode-inappropriate screen selections", async () => {
  await fixture();
  await expect(
    workspaces.export("demo", {
      action: "preview",
      mode: "application",
      entryScreen: "missing",
    }),
  ).rejects.toMatchObject({ code: "EXPORT_SCREEN" });
  await expect(
    workspaces.export("demo", {
      action: "preview",
      mode: "components",
      screen: "../first",
    }),
  ).rejects.toMatchObject({ code: "EXPORT_SCREEN" });
  await expect(
    workspaces.export("demo", {
      action: "preview",
      mode: "components",
      entryScreen: "first",
    }),
  ).rejects.toMatchObject({ code: "USAGE" });
});

test.each([
  [
    "modified source",
    "src/generated/screens/screen-first.tsx",
    (value: string) => value + "// edited\n",
  ],
  [
    "invalid generated theme",
    "src/theme.ts",
    (value: string) => value + "// edited\n",
  ],
  ["stale theme", "theme.json", () => '{"palette":{"mode":"dark"}}\n'],
])("blocks exports with %s", async (_, file, alter) => {
  await fixture();
  const path = join(project, file);
  await writeFile(path, alter(await readFile(path, "utf8")));
  await expect(
    workspaces.export("demo", { action: "preview", mode: "application" }),
  ).rejects.toMatchObject({ code: "EXPORT_GENERATION" });
});

test("rejects stale accepted revision integrity and missing generation", async () => {
  await fixture();
  await rm(join(project, "src", "generated"), { recursive: true });
  await expect(
    workspaces.export("demo", { action: "preview", mode: "application" }),
  ).rejects.toMatchObject({ code: "EXPORT_GENERATION" });
  const spec = join(project, "spec", "mockup.json");
  await writeFile(spec, (await readFile(spec, "utf8")) + "\n");
  await expect(
    workspaces.export("demo", { action: "preview", mode: "application" }),
  ).rejects.toMatchObject({ code: "REVISION_DIVERGED" });
});

test.each(["ci", "typecheck", "build"] as const)(
  "failed %s cleans the stage and writes no destination",
  async (phase) => {
    await fixture();
    failCi = phase === "ci";
    failTypecheck = phase === "typecheck";
    failBuild = phase === "build";
    const output = join(root, "failed-output");
    await expect(
      workspaces.export("demo", {
        action: "write",
        mode: "application",
        output,
      }),
    ).rejects.toMatchObject({
      code:
        phase === "ci"
          ? "EXPORT_DEPENDENCIES"
          : phase === "typecheck"
            ? "EXPORT_TYPE"
            : "EXPORT_BUILD",
    });
    await expect(readdir(output)).rejects.toMatchObject({ code: "ENOENT" });
    for (const scratch of calls)
      await expect(readdir(scratch)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

test("final publication protects a destination created during independent validation", async () => {
  await fixture();
  const output = join(root, "racing-output");
  changeDuringValidation = async () => {
    await mkdir(output);
    await writeFile(join(output, "user.txt"), "keep me");
  };
  await expect(
    workspaces.export("demo", { action: "write", mode: "application", output }),
  ).rejects.toMatchObject({ code: "EXPORT_EXISTS" });
  expect(await readdir(output)).toEqual(["user.txt"]);
  expect(await readFile(join(output, "user.txt"), "utf8")).toBe("keep me");
});

test("publication cleans only its own files after failure and preserves external edits", async () => {
  await fixture();
  const clean = await verifyDestination(join(root, "clean"), workspaceRoot);
  await expect(
    publishExport(clean, new Map([["src/App.tsx", "source"]]), async () => {
      throw new CommandError("EXPORT_CHANGED", "Workspace changed");
    }),
  ).rejects.toMatchObject({ code: "EXPORT_CHANGED" });
  await expect(readdir(clean.path)).rejects.toMatchObject({ code: "ENOENT" });

  const edited = await verifyDestination(join(root, "edited"), workspaceRoot);
  await expect(
    publishExport(edited, new Map([["src/App.tsx", "source"]]), async () => {
      await writeFile(join(edited.path, "src", "App.tsx"), "my edit");
    }),
  ).rejects.toMatchObject({ code: "EXPORT_RECOVERY" });
  expect(await readFile(join(edited.path, "src", "App.tsx"), "utf8")).toBe(
    "my edit",
  );
  expect(await readdir(edited.path)).toContain(".export-pending");
});

test.each([
  'import { engine } from "mui-mockup-engine";',
  'import { App } from "../../../../private/app";',
  'export const App = () => <button data-mockup-id="node" />;',
  'const loader = () => import("react");',
])("source audit rejects nonportable or preview-only code %#", (source) => {
  expect(() =>
    auditExportSources(new Map([["src/index.tsx", source]]), ["react"]),
  ).toThrowError(expect.objectContaining({ code: "EXPORT_SOURCE" }));
});

test("CLI gives JSON plan and structured flag errors", async () => {
  await fixture();
  const cli = fileURLToPath(new URL("../engine/cli.ts", import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      env: { ...process.env, MUI_WORKSPACES_DIR: workspaceRoot },
    });
  const preview = run(
    "export",
    "preview",
    "demo",
    "--mode",
    "components",
    "--screen",
    "first",
  );
  expect(preview.status, preview.stderr).toBe(0);
  expect(JSON.parse(preview.stdout)).toMatchObject({
    status: "eligible",
    mode: "components",
  });
  const invalid = run("export", "demo", "--force", "yes");
  expect(invalid.status).toBe(2);
  expect(JSON.parse(invalid.stderr)).toMatchObject({
    error: { code: "USAGE" },
  });
}, 15_000);

test("blocks unbundled asset references only in selected source and the shared theme", () => {
  const screens = [
    {
      id: "clean",
      name: "Clean",
      viewport: { width: 640, height: 480 },
      root: {
        id: "clean-root",
        component: "Button",
        children: ["Example: url(...)"],
      },
    },
    {
      id: "image",
      name: "Image",
      viewport: { width: 640, height: 480 },
      root: {
        id: "image-root",
        component: "Avatar",
        props: { src: "/synthetic-test-root/avatar.png" },
      },
    },
  ];
  const source = {
    schemaVersion: 1 as const,
    id: "asset-check",
    name: "Asset check",
    screens,
  };
  const selection = (index: number) => [
    { ...screens[index], file: "screen.tsx", exportName: "Screen", ranges: [] },
  ];
  expect(() => auditPortableAssets(source, selection(0), {})).not.toThrow();
  expect(() => auditPortableAssets(source, selection(1), {})).toThrowError(
    expect.objectContaining({
      code: "EXPORT_ASSETS",
      detail: "/screens/1/root/props/src",
    }),
  );
  expect(() =>
    auditPortableAssets(source, selection(0), {
      components: {
        MuiButton: {
          styleOverrides: {
            root: {
              backgroundImage: "url(https://example.test/asset.png)",
            },
          },
        },
      },
    }),
  ).toThrowError(expect.objectContaining({ code: "EXPORT_ASSETS" }));
});

test("a changed workspace during independent validation prevents publication", async () => {
  await fixture();
  const output = join(root, "changed-workspace");
  const path = join(project, "theme.json");
  changeDuringValidation = async () => {
    await writeFile(path, '{"palette":{"mode":"dark"}}\n');
  };
  await expect(
    workspaces.export("demo", { action: "write", mode: "application", output }),
  ).rejects.toMatchObject({ code: "EXPORT_CHANGED" });
  await expect(readdir(output)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(path, "utf8")).toBe('{"palette":{"mode":"dark"}}\n');
});
