import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium } from "../engine/browser-render.ts";
import { currentGeneration } from "../engine/generation.ts";
import { runNpm } from "../engine/npm.ts";
import { startPreview } from "../engine/preview.ts";
import { parseRenderManifest } from "../engine/render-manifest.ts";
import { readRevisionState } from "../engine/revision-store.ts";
import { Workspaces } from "../engine/workspaces.ts";

const root = await mkdtemp(join(tmpdir(), "mui-interactions-integration-"));
const workspaces = new Workspaces(root, runNpm);
const fixture = fileURLToPath(
  new URL("../../tests/fixtures/prototypes/invitations.json", import.meta.url),
);
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const selectors = process.env.MUI_INTERACTION_SELECTOR
  ? [process.env.MUI_INTERACTION_SELECTOR]
  : ["5", "7", "latest"];

try {
  for (const selector of selectors) {
    const name = `mui-${selector}`;
    const workspace = await workspaces.init(name, selector);
    const path = join(root, name);
    await workspaces.rendering(name, { action: "setup" });
    await workspaces.spec(name, {
      action: "validate",
      file: fileURLToPath(
        new URL(
          "../../tests/fixtures/prototypes/controls.json",
          import.meta.url,
        ),
      ),
    });
    await workspaces.spec(name, { action: "create", file: fixture });
    const initial = (await readRevisionState(path)).record!.id;
    const generate = () =>
      workspaces.generation(name, { action: "generate", force: false });
    await generate();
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
      ],
      { cwd: path, stdio: "pipe" },
    );
    const tracked = [
      "spec/mockup.json",
      "workspace.json",
      "theme.json",
      "package.json",
      "package-lock.json",
    ];
    const snapshotFiles = () =>
      Promise.all(tracked.map((file) => readFile(join(path, file))));
    const before = await snapshotFiles();

    async function browserCheck(expected: string, exercise = false) {
      const snapshot = await currentGeneration(
        path,
        async () => workspace.dependencies,
      );
      const preview = await startPreview(
        path,
        snapshot,
        snapshot.manifest.screens,
        false,
      );
      try {
        const browser = await launchChromium();
        try {
          const page = await browser.newPage();
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          await page.goto(preview.url + "?screen=invitations");
          const dialog = page.getByRole("dialog");
          const input = dialog.getByRole("textbox", { name: "Email" });
          const toggle = dialog.getByLabel("Send copy");
          await page.getByRole("button", { name: "Open invitation" }).click();
          await dialog.waitFor();
          assert.equal(await input.inputValue(), expected);
          if (!exercise) return;
          await input.fill("pat@example.test");
          assert.equal(await input.inputValue(), "pat@example.test");
          await toggle.click();
          assert.equal(await toggle.isChecked(), true);
          await dialog.getByRole("tab", { name: "Review" }).click();
          await dialog.getByText("Review selected").waitFor();
          await dialog.getByRole("button", { name: "Cancel" }).click();
          await dialog.waitFor({ state: "hidden" });
          await page.getByRole("button", { name: "Open invitation" }).click();
          assert.equal(await input.inputValue(), "");
          assert.equal(await toggle.isChecked(), false);
          await dialog.getByRole("button", { name: "Send invitation" }).click();
          await page.getByText("Invitation sent").waitFor();
          await page.getByRole("button", { name: "View summary" }).click();
          await page
            .getByRole("heading", { name: "Invitation summary" })
            .waitFor();
          assert.equal(
            new URL(page.url()).searchParams.get("screen"),
            "invitations",
          );
          await page
            .getByRole("button", { name: "Back to invitations" })
            .click();
          await page.getByRole("button", { name: "Open invitation" }).waitFor();
          assert.equal(await dialog.count(), 0);
          await page.goto(
            preview.url + "?screen=invitations&scenario=open-dialog",
          );
          await dialog.waitFor();
          assert.equal(await input.inputValue(), "alex@example.test");
          assert.equal(await toggle.isChecked(), true);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          assert.deepEqual(errors, []);
        } finally {
          await browser.close();
        }
      } finally {
        await preview.close();
      }
    }

    await browserCheck("", true);
    assert.deepEqual(await snapshotFiles(), before);
    const render = (scenario?: string) =>
      workspaces.rendering(name, {
        action: "render",
        screen: "invitations",
        scenario,
        fullPage: false,
        instrument: true,
      });
    await render();
    await render("open-dialog");
    const rendered = join(path, "renders");
    const scenarioPath = join(
      rendered,
      "screens",
      "screen-invitations.scenario-open-dialog.png",
    );
    const defaultPath = join(rendered, "screens", "screen-invitations.png");
    const initialScenario = await readFile(scenarioPath);
    const initialDefault = await readFile(defaultPath);
    assert.notDeepEqual(initialScenario, initialDefault);
    await render("open-dialog");
    assert.deepEqual(await readFile(scenarioPath), initialScenario);
    assert.deepEqual(await readFile(defaultPath), initialDefault);
    const manifest = parseRenderManifest(
      await readFile(join(rendered, "manifest.json")),
    );
    assert.ok(
      manifest.screens.some(
        ({ scenarioId, initialStateHash }) =>
          scenarioId === "open-dialog" && initialStateHash,
      ),
    );

    const patch = join(root, name + ".json");
    await writeFile(
      patch,
      JSON.stringify({
        schemaVersion: 1,
        baseRevision: initial,
        description: "Prefill invite on open",
        operations: [
          {
            op: "setEvent",
            nodeId: "open-invite",
            event: "onClick",
            actions: [
              { action: "setState", target: "dialog-open", value: true },
              {
                action: "setState",
                target: "email",
                value: "revised@example.test",
              },
            ],
          },
        ],
      }),
    );
    await workspaces.revision(name, { action: "preview", file: patch });
    assert.deepEqual(await snapshotFiles(), before);
    await workspaces.revision(name, { action: "apply", file: patch });
    await generate();
    await browserCheck("revised@example.test");
    await workspaces.revision(name, { action: "restore", id: initial });
    await generate();
    await browserCheck("");
    assert.deepEqual(await snapshotFiles(), before);
    console.log(
      `${selector}: interactive controls, scenarios and restored workflow verified on MUI ${workspace.resolvedMui}`,
    );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
