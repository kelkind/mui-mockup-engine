import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseMockup } from "../engine/mockup.ts";
import { runNpm } from "../engine/npm.ts";
import { parseRevisionPatch } from "../engine/revision-patch.ts";
import { readRevisionState } from "../engine/revision-store.ts";
import { Workspaces } from "../engine/workspaces.ts";

const root = await mkdtemp(join(tmpdir(), "mui-revisions-integration-"));
const workspaces = new Workspaces(root, runNpm);
const fixture = (path: string) =>
  fileURLToPath(new URL(`../../tests/fixtures/${path}`, import.meta.url));

async function tree(path: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory())
      for (const [child, content] of Object.entries(await tree(file)))
        result[`${entry.name}/${child}`] = content;
    else result[entry.name] = (await readFile(file)).toString("base64");
  }
  return result;
}

try {
  const selectors = process.env.MUI_REVISION_SELECTOR
    ? [process.env.MUI_REVISION_SELECTOR]
    : ["5", "7", "latest"];
  for (const selector of selectors) {
    const name = `mui-${selector.replaceAll(".", "-")}`;
    const workspace = await workspaces.init(name, selector);
    const path = join(root, name);
    await workspaces.rendering(name, { action: "setup" });
    await workspaces.theme(name, {
      action: "apply",
      file: fixture(
        selector === "latest" ? "themes/dark.json" : "themes/light.json",
      ),
    });
    const spec = fixture("mockups/employee-directory.json");
    await workspaces.spec(name, { action: "create", file: spec });
    const initial = (await readRevisionState(path)).record!.id;
    const generate = () =>
      workspaces.generation(name, { action: "generate", force: false });
    const render = (screen?: string) =>
      workspaces.rendering(name, {
        action: "render",
        screen,
        fullPage: false,
        instrument: true,
      });
    const capture = () => tree(join(path, "renders"));
    const persistent = async () => ({
      spec: await tree(join(path, "spec")),
      history: await tree(join(path, "revisions")),
      generated: await tree(join(path, "src")),
      renders: await capture(),
      manifests: await Promise.all(
        [
          "theme.json",
          "package.json",
          "package-lock.json",
          "workspace.json",
        ].map((file) => readFile(join(path, file))),
      ),
    });
    await generate();
    await render();
    const before = await persistent();
    const inspected = await workspaces.spec(name, {
      action: "inspect",
      node: "add-employee",
    });
    assert.ok(
      "location" in inspected &&
        inspected.location?.parentId === "directory-toolbar",
    );
    const patch = parseRevisionPatch(
      await readFile(fixture("revisions/employees.patch.json"), "utf8"),
    );
    patch.baseRevision = initial;
    const patchFile = join(root, name + "-patch.json");
    await writeFile(patchFile, JSON.stringify(patch));
    const preview = await workspaces.revision(name, {
      action: "preview",
      file: patchFile,
    });
    assert.ok(
      "changes" in preview &&
        preview.changes?.affectedScreenIds.join() === "employees",
    );
    assert.deepEqual(await persistent(), before);
    await workspaces.revision(name, { action: "apply", file: patchFile });
    const current = await readRevisionState(path);
    assert.deepEqual(
      current.accepted?.document.screens[1],
      parseMockup(await readFile(spec, "utf8")).screens[1],
    );
    assert.equal(
      (await workspaces.generation(name, { action: "inspect" })).status,
      "stale",
    );
    assert.equal(
      (await workspaces.rendering(name, { action: "inspect" }))?.status,
      "stale",
    );
    await generate();
    const fresh = await workspaces.rendering(name, { action: "inspect" });
    assert.ok(
      fresh &&
        "screens" in fresh &&
        fresh.screens?.some(
          (item) =>
            "freshness" in item &&
            item.id === "invite" &&
            item.freshness === "current",
        ),
    );
    await render("employees");
    const after = await capture();
    assert.notEqual(
      after["screens/screen-employees.png"],
      before.renders["screens/screen-employees.png"],
    );
    assert.equal(
      after["screens/screen-invite.png"],
      before.renders["screens/screen-invite.png"],
    );
    assert.equal(
      after["screens/screen-invite.metadata.json"],
      before.renders["screens/screen-invite.metadata.json"],
    );
    await assert.rejects(
      workspaces.revision(name, { action: "apply", file: patchFile }),
      { code: "REVISION_STALE" },
    );

    const bad = join(root, name + "-bad.json");
    const versionOperation = {
      op: "setProp",
      nodeId: "add-employee",
      path: ["loading"],
      value: true,
    };
    await writeFile(
      bad,
      JSON.stringify({
        ...patch,
        baseRevision: current.record!.id,
        operations: [versionOperation],
      }),
    );
    if (workspace.resolvedMui.startsWith("5."))
      await assert.rejects(
        workspaces.revision(name, { action: "apply", file: bad }),
        { code: "SPEC_TYPE" },
      );
    else
      assert.equal(
        (
          (await workspaces.revision(name, {
            action: "preview",
            file: bad,
          })) as { status: string }
        ).status,
        "preview",
      );
    const invalidOperation = {
      op: "setProp",
      nodeId: "add-employee",
      path: ["variant"],
      value: "unsupported",
    };
    await writeFile(
      bad,
      JSON.stringify({
        ...patch,
        baseRevision: current.record!.id,
        operations: [invalidOperation],
      }),
    );
    await assert.rejects(
      workspaces.revision(name, { action: "apply", file: bad }),
      { code: "SPEC_TYPE" },
    );
    assert.equal(
      (await readRevisionState(path)).record?.id,
      current.record!.id,
    );
    await workspaces.revision(name, { action: "restore", id: initial });
    const restored = await readRevisionState(path);
    assert.equal(restored.record?.restoredFrom, initial);
    assert.notEqual(restored.record?.id, initial);
    assert.equal(restored.accepted?.text, await readFile(spec, "utf8"));
    await generate();
    await render("employees");
    const final = await persistent();
    assert.equal(
      final.renders["screens/screen-employees.png"],
      before.renders["screens/screen-employees.png"],
    );
    assert.equal(
      final.renders["screens/screen-invite.png"],
      before.renders["screens/screen-invite.png"],
    );
    assert.deepEqual(final.manifests, before.manifests);
    console.log(
      `${selector}: applied and restored a multi-screen design on MUI ${workspace.resolvedMui}; initial PNG recovered byte-for-byte`,
    );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
