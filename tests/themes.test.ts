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
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { withMockLink } from "./mock-link.ts";
import { parseTheme, themeSource } from "../engine/theme-config.ts";
import { Workspaces } from "../engine/workspaces.ts";
import { fakeNpm } from "./fixtures.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat) };
});

const fixtures = (name: string) =>
  fileURLToPath(new URL(`./fixtures/themes/${name}.json`, import.meta.url));
let scratch: string;
let root: string;
let project: string;
let workspaces: Workspaces;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "mui-theme-unit-"));
  root = join(scratch, "workspaces");
  project = join(root, "demo");
  workspaces = new Workspaces(root, fakeNpm());
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

test.each(["default", "light", "dark"])(
  "parses the %s fixture and generates deterministic native source",
  async (name) => {
    const input = await readFile(fixtures(name), "utf8");
    const theme = parseTheme(input);
    const source = themeSource(theme);
    expect(themeSource(parseTheme(JSON.stringify(theme)))).toBe(source);
    expect(source).toContain('from "@mui/material/styles"');
    expect(source).toContain("satisfies ThemeOptions");
    expect(source).toContain("createTheme(themeOptions)");
    if (name === "light") {
      expect(source).toContain('"&:hover"');
      expect(source).toContain('"@media (min-width: 900px)"');
    }
  },
);

test.each([
  ["{", "/"],
  ['{"palette":{"mode":"violet"}}', "/palette/mode"],
  ['{"shape":{"borderRadius":"10px"}}', "/shape/borderRadius"],
  ['{"shadows":[]}', "/shadows"],
  ['{"cssVariables":true}', "/cssVariables"],
  [
    '{"components":{"MuiButton":{"styleOverrides":{"root":{"&:hover":{"__proto__":{"bad":true}}}}}}}',
    "/components/MuiButton/styleOverrides/root/&:hover/__proto__",
  ],
  [
    '{"typography":{"constructor":{"prototype":{}}}}',
    "/typography/constructor",
  ],
  [
    '{"components":{"MuiButton":{"defaultProps":{"prototype":{}}}}}',
    "/components/MuiButton/defaultProps/prototype",
  ],
  ['{"spacing":1e999}', "/spacing"],
])("rejects invalid or unsafe data at %s", (input, path) => {
  try {
    parseTheme(input);
    throw new Error("Theme unexpectedly accepted.");
  } catch (error) {
    expect(error).toMatchObject({ code: "THEME_STRUCTURE" });
    expect(`${error} ${(error as { detail?: string }).detail}`).toContain(path);
  }
});

async function candidate(name: string, content: string) {
  const path = join(scratch, name + ".json");
  await writeFile(path, content);
  return path;
}

test("creates the default theme and applies and resets a custom theme without touching dependency files", async () => {
  await workspaces.init("demo");
  const manifest = await readFile(join(project, "package.json"));
  const lock = await readFile(join(project, "package-lock.json"));
  const config = join(project, "theme.json");
  const source = join(project, "src", "theme.ts");
  const defaultSource = await readFile(source);
  expect(await workspaces.theme("demo", { action: "inspect" })).toMatchObject({
    status: "current",
    theme: {},
  });

  const file = await candidate(
    "external",
    '{"components":{"MuiButton":{"defaultProps":{"disableElevation":true},"styleOverrides":{"root":{"&:hover":{"color":"red"}}}}}}',
  );
  expect(
    await workspaces.theme("demo", { action: "validate", file }),
  ).toMatchObject({ status: "valid" });
  expect(await readFile(config, "utf8")).toBe("{}\n");
  await workspaces.theme("demo", { action: "apply", file });
  const applied = await readFile(source);
  expect(applied.toString()).toContain('"&:hover"');
  await writeFile(source, "// manual edit");
  expect((await workspaces.theme("demo", { action: "inspect" })).status).toBe(
    "stale",
  );
  await workspaces.theme("demo", { action: "generate" });
  expect(await readFile(source)).toEqual(applied);
  await workspaces.theme("demo", { action: "reset" });
  expect(await readFile(source)).toEqual(defaultSource);
  expect(await readFile(config, "utf8")).toBe("{}\n");
  expect(await readFile(join(project, "package.json"))).toEqual(manifest);
  expect(await readFile(join(project, "package-lock.json"))).toEqual(lock);
});

test("takes type and runtime diagnostics from installed MUI and preserves the previous files", async () => {
  await workspaces.init("demo");
  const config = join(project, "theme.json");
  const source = join(project, "src", "theme.ts");
  const originals = await Promise.all([readFile(config), readFile(source)]);
  const typeInvalid = await candidate(
    "type-invalid",
    '{"palette":{"primary":{"main":16}}}',
  );
  const runtimeInvalid = await candidate(
    "runtime-invalid",
    '{"palette":{"primary":{"main":"unprocessable"}}}',
  );
  const warning = await candidate(
    "warning",
    '{"typography":{"fontFamily":"warn"}}',
  );

  await expect(
    workspaces.theme("demo", { action: "apply", file: typeInvalid }),
  ).rejects.toMatchObject({
    code: "THEME_TYPE",
    detail: expect.stringContaining("src/theme.ts:"),
  });
  await expect(
    workspaces.theme("demo", { action: "apply", file: runtimeInvalid }),
  ).rejects.toMatchObject({
    code: "THEME_RUNTIME",
    detail: expect.stringContaining("unsupported color"),
  });
  expect(
    await workspaces.theme("demo", { action: "validate", file: warning }),
  ).toMatchObject({
    warnings: [expect.stringContaining("native warning")],
  });
  expect(await Promise.all([readFile(config), readFile(source)])).toEqual(
    originals,
  );
  expect(await readdir(project)).not.toContain(".theme-write");
});

test("older workspaces remain unchanged on inspect and validate until an explicit reset", async () => {
  await workspaces.init("demo");
  await rm(join(project, "theme.json"));
  await rm(join(project, "src"), { recursive: true });
  const files = await readdir(project);
  expect(await workspaces.theme("demo", { action: "inspect" })).toMatchObject({
    status: "uninitialized",
    theme: null,
  });
  await workspaces.theme("demo", {
    action: "validate",
    file: fixtures("default"),
  });
  await expect(
    workspaces.theme("demo", { action: "generate" }),
  ).rejects.toMatchObject({ code: "THEME_MISSING" });
  expect(await readdir(project)).toEqual(files);
  await workspaces.theme("demo", { action: "reset" });
  expect(await workspaces.theme("demo", { action: "inspect" })).toMatchObject({
    status: "current",
    theme: {},
  });
});

test("a pending write is detectable and blocks overlapping writers", async () => {
  await workspaces.init("demo");
  await mkdir(join(project, ".theme-write"));
  expect((await workspaces.theme("demo", { action: "inspect" })).status).toBe(
    "pending",
  );
  await expect(
    workspaces.theme("demo", { action: "reset" }),
  ).rejects.toMatchObject({ code: "THEME_BUSY" });

  const source = join(project, "src", "theme.ts");
  const committed = await readFile(source);
  await writeFile(source, "// interrupted before theme.json commit");
  await rm(join(project, ".theme-write"), { recursive: true });
  expect((await workspaces.theme("demo", { action: "inspect" })).status).toBe(
    "stale",
  );
  await workspaces.theme("demo", { action: "generate" });
  expect(await readFile(source)).toEqual(committed);
  expect(await readFile(join(project, "theme.json"), "utf8")).toBe("{}\n");
});

test("reports native theme filesystem permissions separately from invalid options", async () => {
  await workspaces.init("demo");
  const entry = join(
    project,
    "node_modules",
    "@mui",
    "material",
    "styles",
    "index.js",
  );
  await writeFile(
    entry,
    `
    exports.createTheme = () => {
      throw Object.assign(new Error("blocked by policy"), {
        code: "EPERM", syscall: "open", path: __filename
      });
    };
  `,
  );
  const file = await candidate("restricted-theme", "{}");
  await expect(
    workspaces.theme("demo", { action: "apply", file }),
  ).rejects.toMatchObject({
    code: "THEME_ENVIRONMENT",
    detail: expect.stringContaining(`open [EPERM] at ${await realpath(entry)}`),
  });
  expect(await readFile(join(project, "theme.json"), "utf8")).toBe("{}\n");
});

test("refuses a symlinked source directory and writes nothing to its target", async () => {
  await workspaces.init("demo");
  await rm(join(project, "src"), { recursive: true });
  const outside = join(scratch, "outside");
  await mkdir(outside);
  await withMockLink(join(project, "src"), async () => {
    await expect(
      workspaces.theme("demo", { action: "reset" }),
    ).rejects.toMatchObject({ code: "THEME_ENVIRONMENT" });
  });
  expect(await readdir(outside)).toEqual([]);
});

test("rejects a linked theme input before applying it", async () => {
  await workspaces.init("demo");
  const file = await candidate("linked-input", "{}");
  await withMockLink(file, async () => {
    await expect(
      workspaces.theme("demo", { action: "apply", file }),
    ).rejects.toMatchObject({ code: "THEME_ENVIRONMENT" });
  });
  expect(await readFile(join(project, "theme.json"), "utf8")).toBe("{}\n");
});

test("reports missing installed MUI separately and still inspects offline", async () => {
  await workspaces.init("demo");
  await rm(join(project, "node_modules"), { recursive: true });
  expect((await workspaces.theme("demo", { action: "inspect" })).status).toBe(
    "current",
  );
  await expect(
    workspaces.theme("demo", { action: "validate", file: fixtures("default") }),
  ).rejects.toMatchObject({ code: "THEME_ENVIRONMENT" });
});

test("theme CLI reports JSON results and errors on separate streams", async () => {
  await workspaces.init("demo");
  const cli = fileURLToPath(new URL("../engine/cli.ts", import.meta.url));
  const options = {
    env: { ...process.env, MUI_WORKSPACES_DIR: root },
    encoding: "utf8" as const,
  };
  const inspect = spawnSync(
    process.execPath,
    [cli, "theme", "inspect", "demo"],
    options,
  );
  expect(inspect.status, inspect.stderr).toBe(0);
  expect(JSON.parse(inspect.stdout)).toMatchObject({
    status: "current",
    theme: {},
  });
  const malformed = await candidate("malformed", "{");
  const invalid = spawnSync(
    process.execPath,
    [cli, "theme", "apply", "demo", "--file", malformed],
    options,
  );
  expect(invalid.status).toBe(1);
  expect(invalid.stdout).toBe("");
  expect(JSON.parse(invalid.stderr)).toMatchObject({
    error: { code: "THEME_STRUCTURE" },
  });
});
