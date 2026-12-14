import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runNpm } from "../engine/npm.ts";
import { Workspaces } from "../engine/workspaces.ts";

const root = await mkdtemp(join(tmpdir(), "mui themes integration-"));
const workspaces = new Workspaces(root, runNpm);
const fixture = (name: string) =>
  fileURLToPath(
    new URL(`../../tests/fixtures/themes/${name}.json`, import.meta.url),
  );

try {
  const invalid = join(root, "invalid.json");
  const invalidColor = join(root, "color.json");
  const loading = join(root, "loading.json");
  await writeFile(invalid, '{"palette":{"primary":{"main":42}}}');
  await writeFile(
    invalidColor,
    '{"palette":{"primary":{"main":"definitely-invalid-color"}}}',
  );
  await writeFile(
    loading,
    '{"components":{"MuiButton":{"defaultProps":{"loading":true}}}}',
  );

  const selectors = process.env.MUI_COMPILER_SELECTOR
    ? [process.env.MUI_COMPILER_SELECTOR]
    : ["5", "5.15.5", "7", "latest"];
  for (const selector of selectors) {
    const name = `mui-${selector.replaceAll(".", "-")}`;
    const workspace = await workspaces.init(name, selector);
    const path = join(root, name);
    const manifest = await readFile(join(path, "package.json"));
    const lock = await readFile(join(path, "package-lock.json"));
    assert.equal(
      (await workspaces.theme(name, { action: "inspect" })).status,
      "current",
    );
    await workspaces.theme(name, {
      action: "validate",
      file: fixture("default"),
    });
    await workspaces.theme(name, { action: "validate", file: fixture("dark") });
    await workspaces.theme(name, { action: "apply", file: fixture("light") });
    const sourcePath = join(path, "src", "theme.ts");
    const configPath = join(path, "theme.json");
    const source = await readFile(sourcePath);
    const config = await readFile(configPath);
    assert.match(source.toString(), /satisfies ThemeOptions/);
    await workspaces.theme(name, { action: "generate" });
    assert.deepEqual(await readFile(sourcePath), source);
    await assert.rejects(
      workspaces.theme(name, { action: "apply", file: invalid }),
      { code: "THEME_TYPE" },
    );
    await assert.rejects(
      workspaces.theme(name, { action: "apply", file: invalidColor }),
      { code: "THEME_RUNTIME" },
    );
    if (selector === "5" || selector.startsWith("5.")) {
      await assert.rejects(
        workspaces.theme(name, { action: "validate", file: loading }),
        { code: "THEME_TYPE" },
      );
    } else {
      await workspaces.theme(name, { action: "validate", file: loading });
    }
    assert.deepEqual(await readFile(sourcePath), source);
    assert.deepEqual(await readFile(configPath), config);
    assert.deepEqual(await readFile(join(path, "package.json")), manifest);
    assert.deepEqual(await readFile(join(path, "package-lock.json")), lock);
    console.log(
      `${selector}: validated native themes with MUI ${workspace.resolvedMui}`,
    );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
