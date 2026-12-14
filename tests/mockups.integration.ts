import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runNpm } from "../engine/npm.ts";
import { Workspaces } from "../engine/workspaces.ts";
import { SpecError } from "../engine/mockup.ts";

const directory = await mkdtemp(join(tmpdir(), "mui-mockup-integration-"));
const root = join(directory, "workspaces");
const workspaces = new Workspaces(root, runNpm);
const fixture = (name: string) =>
  fileURLToPath(
    new URL(`../../tests/fixtures/mockups/${name}.json`, import.meta.url),
  );
async function candidate(id: string, component: string, props: object = {}) {
  const file = join(directory, id + ".json");
  await writeFile(
    file,
    JSON.stringify({
      schemaVersion: 1,
      id,
      name: id,
      screens: [
        {
          id: "screen",
          name: "Screen",
          viewport: { width: 640, height: 480 },
          root: { id: "root", component, props },
        },
      ],
    }),
  );
  return file;
}
function verifyError(code: string) {
  return (error: unknown) => {
    if (!(error instanceof SpecError) || error.code !== code) throw error;
    assert.equal(error.diagnostics[0].nodeId, "root");
    return true;
  };
}

try {
  const loading = await candidate("loading", "Button", { loading: true });
  const gridLegacy = await candidate("grid-legacy", "Grid", {
    item: true,
    xs: 6,
  });
  const gridModern = await candidate("grid-modern", "Grid", {
    size: { xs: 12, md: 6 },
  });
  const invalid = await candidate("invalid", "Button", { variant: "bogus" });
  const missing = await candidate("missing", "icon:NonexistentMockupIcon");
  for (const selector of ["5", "7", "latest"]) {
    const name = `mui-${selector}`;
    const workspace = await workspaces.init(name, selector);
    const path = join(root, name);
    const original = await Promise.all(
      ["package.json", "package-lock.json", "theme.json", "src/theme.ts"].map(
        (file) => readFile(join(path, file)),
      ),
    );
    const list = await workspaces.component(name);
    assert.ok(
      "components" in list &&
        list.components.some(
          ({ id, availability }) =>
            id === "Button" && availability === "available",
        ),
    );
    assert.equal(
      (
        (await workspaces.component(name, "icon:Add")) as {
          availability: string;
        }
      ).availability,
      "available",
    );
    const validate = (file: string) =>
      workspaces.spec(name, { action: "validate", file });
    const employee = fixture("employee-directory");
    const first = await validate(employee);
    assert.deepEqual(await validate(employee), first);
    for (const spec of ["profile-settings", "dashboard", "invite-dialog"])
      await validate(fixture(spec));
    await assert.rejects(validate(invalid), verifyError("SPEC_TYPE"));
    await assert.rejects(validate(missing), verifyError("SPEC_EXPORT"));
    if (selector === "5") {
      await assert.rejects(validate(loading), verifyError("SPEC_TYPE"));
      await validate(gridLegacy);
      await assert.rejects(validate(gridModern), verifyError("SPEC_TYPE"));
    } else {
      await validate(loading);
      await validate(gridModern);
      await assert.rejects(validate(gridLegacy), verifyError("SPEC_TYPE"));
    }
    await workspaces.spec(name, { action: "create", file: employee });
    assert.deepEqual(
      await readFile(join(path, "spec", "mockup.json")),
      await readFile(employee),
    );
    assert.deepEqual(
      await Promise.all(
        ["package.json", "package-lock.json", "theme.json", "src/theme.ts"].map(
          (file) => readFile(join(path, file)),
        ),
      ),
      original,
    );
    assert.deepEqual(await readdir(join(path, "spec")), ["mockup.json"]);
    assert.ok(!(await readdir(path)).includes("__mockup_validation__.tsx"));
    console.log(
      `${selector}: validated static mockups on MUI ${workspace.resolvedMui}`,
    );
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
