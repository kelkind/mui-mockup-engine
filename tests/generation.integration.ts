import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseManifest } from "../engine/generation-manifest.ts";
import { parseMockup } from "../engine/mockup.ts";
import { runNpm } from "../engine/npm.ts";
import { Workspaces } from "../engine/workspaces.ts";

const root = await mkdtemp(join(tmpdir(), "mui generation integration-"));
const workspaces = new Workspaces(root, runNpm);
const fixture = (path: string) =>
  fileURLToPath(new URL(`../../tests/fixtures/${path}`, import.meta.url));
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");

try {
  const selectors = process.env.MUI_COMPILER_SELECTOR
    ? [process.env.MUI_COMPILER_SELECTOR]
    : ["5", "5.15.5", "7", "latest"];
  for (const selector of selectors) {
    const name = `mui-${selector.replaceAll(".", "-")}`;
    const workspace = await workspaces.init(name, selector);
    const path = join(root, name);
    await workspaces.theme(name, {
      action: "apply",
      file: fixture("themes/light.json"),
    });

    const document = parseMockup(
      await readFile(fixture("mockups/employee-directory.json"), "utf8"),
    );
    const legacy = selector === "5" || selector.startsWith("5.");
    document.screens[0].root.children?.push(
      {
        id: "grid-demo",
        component: "Grid",
        props: legacy ? { item: true, xs: 6 } : { size: { xs: 12, md: 6 } },
      },
      {
        id: "button-demo",
        component: "Button",
        props: legacy ? { disabled: true } : { loading: true },
        children: ["Waiting"],
      },
    );
    const candidate = join(root, `${name}.json`);
    await writeFile(candidate, JSON.stringify(document, null, 2) + "\n");
    await workspaces.spec(name, { action: "create", file: candidate });

    const snapshot = (files: readonly string[]) =>
      Promise.all(files.map((file) => readFile(join(path, file))));
    const authoritative = [
      "package.json",
      "package-lock.json",
      "workspace.json",
      "theme.json",
      "src/theme.ts",
      "spec/mockup.json",
    ];
    const original = await snapshot(authoritative);
    const generate = (force = false) =>
      workspaces.generation(name, { action: "generate", force });
    const inspect = () => workspaces.generation(name, { action: "inspect" });
    await generate();
    const manifestPath = "src/generated/manifest.json";
    const manifest = parseManifest(
      await readFile(join(path, manifestPath), "utf8"),
    );
    const generated = [
      manifestPath,
      ...Object.keys(manifest.files).map((file) => "src/generated/" + file),
    ];
    const artifacts = await snapshot(generated);
    assert.deepEqual(
      manifest.screens.map(({ exportName }) => exportName),
      ["EmployeesScreen", "InviteScreen"],
    );
    const employees = artifacts[2].toString();
    assert.match(employees, /export function EmployeesScreen/);
    assert.match(employees, /from "@mui\/icons-material\/Add"/);
    assert.match(
      employees,
      legacy ? /item xs=\{6\}/ : /size=\{\{ xs: 12, md: 6 \}\}/,
    );
    assert.doesNotMatch(
      artifacts.slice(1).join("\n"),
      /mockup-engine|ThemeProvider|CssBaseline/,
    );
    execFileSync(
      process.execPath,
      [
        tsc,
        "--noEmit",
        "--strict",
        "--skipLibCheck",
        "--target",
        "ES2022",
        "--module",
        "ESNext",
        "--moduleResolution",
        "Bundler",
        "--jsx",
        "react-jsx",
        "src/generated/index.ts",
        "src/theme.ts",
      ],
      { cwd: path, stdio: "pipe" },
    );
    assert.equal((await inspect()).status, "current");
    await generate();
    assert.deepEqual(await snapshot(generated), artifacts);

    const edited = generated[2];
    await writeFile(join(path, edited), "// manual edit\n");
    const damaged = await inspect();
    assert.ok(
      "modifiedFiles" in damaged &&
        damaged.modifiedFiles.includes(manifest.screens[0].file),
    );
    await assert.rejects(generate(), { code: "GENERATION_MODIFIED" });
    await generate(true);
    assert.deepEqual(await snapshot(generated), artifacts);
    assert.deepEqual(await snapshot(authoritative), original);
    console.log(
      `${selector}: generated, compiled, and verified repeatable sources on MUI ${workspace.resolvedMui}`,
    );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
