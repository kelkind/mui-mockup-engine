import { readRevisionState } from "../engine/revision-store.ts";
import { spawnSync } from "node:child_process";
import {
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
import { format } from "prettier";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { linkMetadata } from "./mock-link.ts";
import { hash, parseManifest } from "../engine/generation-manifest.ts";
import { parseMockup, type MockupNode } from "../engine/mockup.ts";
import {
  emitScreens,
  mapScreenSource,
  screenExportName,
  screenFile,
} from "../engine/screen-source.ts";
import { Workspaces } from "../engine/workspaces.ts";
import { fakeNpm, installComponentFixtures } from "./fixtures.ts";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, rename: vi.fn(real.rename), readdir: vi.fn(real.readdir) };
});

const screen = (id: string, root: MockupNode) => ({
  id,
  name: "Editable title",
  viewport: { width: 640, height: 480 },
  root,
});
const document = (...screens: ReturnType<typeof screen>[]) => ({
  schemaVersion: 1,
  id: "demo",
  name: "Demo",
  screens,
});
const button = (id: string): MockupNode => ({
  id,
  component: "Button",
  children: ["Save"],
});

test("uses injective screen names and portable paths based on stable IDs", () => {
  const ids = [
    "profile",
    "profile-settings",
    "profile--settings",
    "profile-",
    "p1",
    "p-1",
    "p1-2",
    "p-12",
    "con",
  ];
  const names = ids.map(screenExportName);
  expect(new Set(names).size).toBe(ids.length);
  expect(names).toEqual([
    "ProfileScreen",
    "ProfileSettingsScreen",
    "Profile_SettingsScreen",
    "Profile_Screen",
    "P1Screen",
    "P_1Screen",
    "P1_2Screen",
    "P_12Screen",
    "ConScreen",
  ]);
  expect(screenFile("con")).toBe("screens/screen-con.tsx");
  const first = emitScreens(
    parseMockup(
      JSON.stringify(document(screen("profile-settings", button("save")))),
    ),
  )[0];
  const edited = document(screen("profile-settings", button("save")));
  edited.screens[0].name = "Renamed";
  expect(emitScreens(parseMockup(JSON.stringify(edited)))[0].source).toBe(
    first.source,
  );
});

test("shares native emission, preserves values and CSS ordering, and maps the formatted output", async () => {
  const special = ' A <b>{name}</b> & "quotes"\r\n next ';
  const spec = document(
    screen("details", {
      id: "root",
      component: "Stack",
      props: {
        direction: { xs: "column", md: "row" },
        sx: { marginTop: 3, margin: 0, "&:hover": { color: "red" } },
      },
      children: [
        {
          id: "compact",
          component: "Button",
          props: {
            disabled: true,
            fullWidth: false,
            size: 3,
            title: special,
            value: [null, 1, "x"],
          },
          elements: {
            startIcon: {
              id: "first",
              component: "icon:Add",
              props: { color: "primary" },
            },
          },
          children: [
            "first",
            " ",
            special,
            "",
            { id: "row-icon", component: "icon:Add" },
          ],
        },
        {
          id: "list-item-icon",
          component: "ListItemIcon",
          children: [{ id: "collision", component: "icon:ListItem" }],
        },
      ],
    }),
  );
  const [value] = emitScreens(parseMockup(JSON.stringify(spec)));
  const formatted = await format(value.source, {
    parser: "typescript",
    endOfLine: "lf",
  });
  expect(
    await format(value.source, { parser: "typescript", endOfLine: "lf" }),
  ).toBe(formatted);
  expect(formatted).toContain(
    'import { Button, ListItemIcon, Stack } from "@mui/material";',
  );
  expect(formatted.match(/@mui\/icons-material\/Add/g)).toHaveLength(1);
  expect(formatted).toContain(
    'import ListItemIcon$2 from "@mui/icons-material/ListItem";',
  );
  expect(formatted).toContain("disabled");
  expect(formatted).toContain("fullWidth={false}");
  expect(formatted).toContain("size={3}");
  expect(formatted).toContain('direction={{ xs: "column", md: "row" }}');
  expect(formatted).toContain('value={[null, 1, "x"]}');
  expect(formatted).toContain("A <b>{name}</b> &");
  expect(formatted).toContain("{` `}");
  expect(formatted.indexOf("marginTop: 3")).toBeLessThan(
    formatted.indexOf("margin: 0"),
  );
  const ranges = mapScreenSource(value, formatted);
  for (const [nodeId, suffix, snippet] of [
    ["first", "/elements/startIcon/props/color", 'color="primary"'],
    ["first", "/elements/startIcon", "<AddIcon"],
    ["compact", "/children/2", "A <b>{name}</b> &"],
    ["root", "/props/direction/md", '"row"'],
  ]) {
    const range = ranges.find(
      (item) => item.nodeId === nodeId && item.path.endsWith(suffix),
    )!;
    expect(formatted.slice(range.start, range.end)).toContain(snippet);
  }
});

let root: string;
let project: string;
let output: string;
let stage: string;
let workspaces: Workspaces;
const realFs =
  await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "generation-unit-"));
  project = join(root, "demo");
  output = join(project, "src", "generated");
  stage = join(project, "src", ".generation-write");
  workspaces = new Workspaces(root, fakeNpm());
  vi.mocked(rename).mockImplementation(realFs.rename);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function initialize() {
  const workspace = await workspaces.init("demo");
  await installComponentFixtures(project, workspace.dependencies);
  const candidate = join(root, "initial.json");
  await writeFile(
    candidate,
    JSON.stringify(
      document(
        screen("first", {
          ...button("save"),
          elements: { startIcon: { id: "add", component: "icon:Add" } },
        }),
        screen("second", button("next")),
      ),
    ),
  );
  await workspaces.spec("demo", { action: "create", file: candidate });
}

const generate = (force = false) =>
  workspaces.generation("demo", { action: "generate", force });
const inspect = () => workspaces.generation("demo", { action: "inspect" });
const manifest = () =>
  readFile(join(output, "manifest.json"), "utf8").then(parseManifest);
const snapshot = (files: readonly string[], directory = output) =>
  Promise.all(files.map((file) => readFile(join(directory, file), "utf8")));
const generatedPaths = [
  "manifest.json",
  "index.ts",
  screenFile("first"),
  screenFile("second"),
];

test("publishes multi-screen TSX and index with deterministic manifest, hashes and mappings", async () => {
  await initialize();
  expect(await inspect()).toMatchObject({
    status: "missing",
    inputConsistency: "unknown",
  });
  const authoritative = [
    "theme.json",
    "src/theme.ts",
    "spec/mockup.json",
    "workspace.json",
    "package.json",
    "package-lock.json",
  ];
  const original = await snapshot(authoritative, project);
  expect(await generate()).toMatchObject({ status: "generated" });
  const first = await snapshot(generatedPaths);
  const metadata = await manifest();
  expect(
    metadata.screens.map(({ id, exportName, viewport }) => [
      id,
      exportName,
      viewport.width,
    ]),
  ).toEqual([
    ["first", "FirstScreen", 640],
    ["second", "SecondScreen", 640],
  ]);
  expect(metadata.files).toEqual({
    "index.ts": hash(first[1]),
    [screenFile("first")]: hash(first[2]),
    [screenFile("second")]: hash(first[3]),
  });
  expect(metadata.inputs.specification).toBe(hash(original[2]));
  expect(first[1]).toBe(
    'export { FirstScreen } from "./screens/screen-first";\nexport { SecondScreen } from "./screens/screen-second";\n',
  );
  expect(first[2]).toContain("export function FirstScreen()");
  expect(metadata.screens[0].ranges).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        nodeId: "add",
        path: "/screens/0/root/elements/startIcon",
      }),
    ]),
  );
  expect(await inspect()).toMatchObject({
    status: "current",
    inputConsistency: "current",
  });
  await generate();
  expect(await snapshot(generatedPaths)).toEqual(first);
  expect(await snapshot(authoritative, project)).toEqual(original);
  expect(await readdir(join(project, "src"))).toEqual([
    "generated",
    "theme.ts",
  ]);
});

test("detects stale raw inputs and regenerates after missing tracked files", async () => {
  await initialize();
  await generate();
  const spec = join(project, "spec", "mockup.json");
  const original = await readFile(spec, "utf8");
  await writeFile(spec, original + "\n");
  expect(await inspect()).toMatchObject({
    status: "stale",
    staleInputs: ["prerequisites"],
  });
  await expect(generate()).rejects.toMatchObject({ code: "REVISION_DIVERGED" });
  await writeFile(spec, original);
  await rm(join(output, "index.ts"));
  expect(await inspect()).toMatchObject({
    status: "damaged",
    inputConsistency: "current",
    missingFiles: ["index.ts"],
  });
  await generate();
  expect(await inspect()).toMatchObject({ status: "current" });
});

test("refuses local edits by default and untracked entries even with force", async () => {
  await initialize();
  await generate();
  const first = await snapshot(generatedPaths);
  const edited = join(output, screenFile("first"));
  const stray = join(output, "screens", "notes.txt");
  await writeFile(edited, "// changed\n");
  expect(await inspect()).toMatchObject({
    status: "damaged",
    modifiedFiles: [screenFile("first")],
  });
  await expect(generate()).rejects.toMatchObject({
    code: "GENERATION_MODIFIED",
  });
  await writeFile(stray, "keep me");
  expect(await inspect()).toMatchObject({
    status: "blocked",
    unexpectedFiles: ["screens/notes.txt"],
  });
  await expect(generate(true)).rejects.toMatchObject({
    code: "GENERATION_UNTRACKED",
  });
  expect(await readFile(stray, "utf8")).toBe("keep me");
  await rm(stray);
  await generate(true);
  expect(await snapshot(generatedPaths)).toEqual(first);
});

test("rejects unsupported or missing manifests and never follows generated symlinks", async () => {
  await initialize();
  await generate();
  const manifestPath = join(output, "manifest.json");
  const original = await readFile(manifestPath, "utf8");
  await writeFile(
    manifestPath,
    original.replace('"schemaVersion": 1', '"schemaVersion": 2'),
  );
  expect(await inspect()).toMatchObject({
    status: "blocked",
    diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: "GENERATION_MANIFEST_VERSION" }),
    ]),
  });
  await expect(generate(true)).rejects.toMatchObject({
    code: "GENERATION_MANIFEST_VERSION",
  });
  await rm(manifestPath);
  await expect(generate(true)).rejects.toMatchObject({
    code: "GENERATION_MANIFEST",
  });
  await writeFile(manifestPath, original);
  const outside = join(root, "outside");
  await writeFile(outside, "outside contents");
  const entries = await realFs.readdir(output, { withFileTypes: true });
  linkMetadata(entries.find(({ name }) => name === "index.ts")!);
  await vi
    .mocked(readdir)
    .withImplementation(
      ((...args: Parameters<typeof readdir>) =>
        args[0] === output &&
        args[1] &&
        typeof args[1] === "object" &&
        args[1].withFileTypes
          ? Promise.resolve(entries)
          : realFs.readdir(...args)) as typeof readdir,
      async () => {
        await expect(generate(true)).rejects.toMatchObject({
          code: "GENERATION_UNTRACKED",
        });
      },
    );
  expect(await readFile(outside, "utf8")).toBe("outside contents");
});

test("force keeps existing generated files when formatted candidate fails TypeScript validation", async () => {
  await initialize();
  await generate();
  const edited = join(output, "index.ts");
  await writeFile(edited, "// preserve this until validation passes\n");
  const first = await snapshot(generatedPaths);
  // Exercise formatted-source diagnostics for a pre-revision workspace.
  await rename(join(project, "revisions"), join(root, "legacy-history-backup"));
  const spec = join(project, "spec", "mockup.json");
  await writeFile(
    spec,
    JSON.stringify(
      document(
        screen("first", {
          ...button("save"),
          elements: {
            startIcon: {
              id: "add",
              component: "icon:Add",
              props: { color: 42 },
            },
          },
        }),
      ),
    ),
  );
  await expect(generate(true)).rejects.toMatchObject({
    code: "SPEC_TYPE",
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        screenId: "first",
        nodeId: "add",
        path: "/screens/0/root/elements/startIcon/props/color",
        line: expect.any(Number),
      }),
    ]),
  });
  expect(await snapshot(generatedPaths)).toEqual(first);
});

test("removes obsolete tracked screens while preserving unrelated workspace source", async () => {
  await initialize();
  await generate();
  const userFile = join(project, "src", "user.ts");
  await writeFile(userFile, "export const user = true;\n");
  const patch = join(root, "remove-screen.json");
  await writeFile(
    patch,
    JSON.stringify({
      schemaVersion: 1,
      baseRevision: (await readRevisionState(project)).record!.id,
      description: "Remove the second screen",
      operations: [{ op: "removeScreen", screenId: "second" }],
    }),
  );
  await workspaces.revision("demo", { action: "apply", file: patch });
  await generate();
  expect(await readdir(join(output, "screens"))).toEqual(["screen-first.tsx"]);
  expect(await readFile(userFile, "utf8")).toBe("export const user = true;\n");
});

test("rolls back publication if authoritative inputs change during the directory swap", async () => {
  await initialize();
  await generate();
  const first = await snapshot(generatedPaths);
  const spec = join(project, "spec", "mockup.json");
  vi.mocked(rename).mockImplementation(async (from, to) => {
    await realFs.rename(from, to);
    if (from === join(stage, "candidate") && to === output) {
      await writeFile(
        spec,
        JSON.stringify(document(screen("changed", button("updated")))),
      );
    }
  });
  await expect(generate()).rejects.toMatchObject({
    code: "GENERATION_CHANGED",
  });
  expect(await snapshot(generatedPaths)).toEqual(first);
  expect(await inspect()).toMatchObject({
    status: "stale",
    staleInputs: ["prerequisites"],
  });
});

test("preserves the old generation when the candidate directory rename fails", async () => {
  await initialize();
  await generate();
  const first = await snapshot(generatedPaths);
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (from === join(stage, "candidate") && to === output)
      throw new Error("Injected rename failure");
    await realFs.rename(from, to);
  });
  await expect(generate()).rejects.toThrow("Injected rename failure");
  expect(await snapshot(generatedPaths)).toEqual(first);
  expect(await inspect()).toMatchObject({ status: "current" });
});

test("marks an interrupted swap pending and can recover the backed-up output", async () => {
  await initialize();
  await generate();
  const first = await snapshot(generatedPaths);
  await mkdir(stage);
  await rename(output, join(stage, "previous"));
  expect(await inspect()).toMatchObject({ status: "pending" });
  await expect(generate(true)).rejects.toMatchObject({
    code: "GENERATION_PENDING",
  });
  await rename(join(stage, "previous"), output);
  await rm(stage, { recursive: true });
  expect(await inspect()).toMatchObject({ status: "current" });
  expect(await snapshot(generatedPaths)).toEqual(first);
});

test("generation CLI uses structured output and rejects invalid flags", async () => {
  await initialize();
  const cli = fileURLToPath(new URL("../engine/cli.ts", import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      env: { ...process.env, MUI_WORKSPACES_DIR: root },
      encoding: "utf8",
    });
  const invalid = run("generate", "demo", "--unsafe");
  expect(invalid.status).toBe(2);
  expect(JSON.parse(invalid.stderr)).toMatchObject({
    error: { code: "USAGE" },
  });
  const result = run("generate", "demo");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ status: "generated" });
  const inspection = run("generation", "inspect", "demo");
  expect(JSON.parse(inspection.stdout)).toMatchObject({ status: "current" });
}, 15_000);

test("stale theme output and missing installed pins block generation without repairing files", async () => {
  await initialize();
  await generate();
  const first = await snapshot(generatedPaths);
  const themeSource = join(project, "src", "theme.ts");
  const originalTheme = await readFile(themeSource, "utf8");
  await writeFile(themeSource, "// changed derived theme\n");
  expect(await inspect()).toMatchObject({
    status: "stale",
    staleInputs: ["prerequisites"],
  });
  await expect(generate(true)).rejects.toMatchObject({
    code: "GENERATION_INPUTS",
  });
  expect(await readFile(themeSource, "utf8")).toBe(
    "// changed derived theme\n",
  );
  await writeFile(themeSource, originalTheme);
  await rm(join(project, "node_modules", "react-dom"), { recursive: true });
  await expect(generate()).rejects.toMatchObject({
    code: "GENERATION_DEPENDENCIES",
  });
  expect(await snapshot(generatedPaths)).toEqual(first);
});
