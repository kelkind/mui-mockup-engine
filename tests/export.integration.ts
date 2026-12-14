import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { launchChromium, screenshotOptions } from "../engine/browser-render.ts";
import { hash } from "../engine/generation-manifest.ts";
import { installFlags, runNpm } from "../engine/npm.ts";
import { browserEnvironment } from "../engine/render-config.ts";
import { Workspaces } from "../engine/workspaces.ts";

const root = await mkdtemp(
  join(await realpath(tmpdir()), "mui-export-integration-"),
);
const workspaceRoot = join(root, "workspaces");
const workspaces = new Workspaces(workspaceRoot, runNpm);
const fixture = (file: string) =>
  fileURLToPath(new URL(`../../tests/fixtures/${file}`, import.meta.url));
const selectors = process.env.MUI_EXPORT_SELECTOR
  ? [process.env.MUI_EXPORT_SELECTOR]
  : ["5", "7", "latest"];

async function files(directory: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.name === "node_modules") continue;
    if (entry.isDirectory()) {
      for (const [name, digest] of Object.entries(await files(path)))
        result[`${entry.name}/${name}`] = digest;
    } else result[entry.name] = hash(await readFile(path));
  }
  return result;
}

async function serve(path: string, mode: "dev" | "preview" = "preview") {
  const worker = spawn(
    process.execPath,
    [
      join(path, "node_modules", "vite", "bin", "vite.js"),
      ...(mode === "preview" ? ["preview"] : []),
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--strictPort",
    ],
    { cwd: path, stdio: ["ignore", "pipe", "pipe"] },
  );
  const exited = new Promise<void>((resolve) =>
    worker.once("close", () => resolve()),
  );
  async function close() {
    worker.kill("SIGTERM");
    const timeout = setTimeout(() => worker.kill("SIGKILL"), 3000);
    try {
      await exited;
    } finally {
      clearTimeout(timeout);
    }
  }
  try {
    let combined = "";
    const url = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Vite did not report a port. ${combined}`)),
        15000,
      );
      function onData(bytes: Buffer) {
        combined += bytes.toString();
        const url = stripVTControlCharacters(combined).match(
          /http:\/\/127\.0\.0\.1:\d+\//,
        )?.[0];
        if (url) {
          clearTimeout(timeout);
          resolve(url);
        }
      }
      worker.stdout.on("data", onData);
      worker.stderr.on("data", onData);
      worker.once("close", () => {
        clearTimeout(timeout);
        reject(new Error(combined));
      });
      worker.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
    });
    return { url, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function build(path: string) {
  await runNpm(["ci", ...installFlags], path);
  await runNpm(["run", "typecheck"], path);
  await runNpm(["run", "build"], path);
}

try {
  for (const selector of selectors) {
    const name = `mui-${selector.replaceAll(".", "-")}`;
    const dark = selector === "latest";
    const workspace = await workspaces.init(name, selector);
    const path = join(workspaceRoot, name);
    await workspaces.rendering(name, { action: "setup" });
    await workspaces.theme(name, {
      action: "apply",
      file: fixture(dark ? "themes/dark.json" : "themes/light.json"),
    });
    await workspaces.spec(name, {
      action: "create",
      file: fixture("prototypes/invitations.json"),
    });
    await workspaces.generation(name, { action: "generate", force: false });
    await workspaces.rendering(name, {
      action: "render",
      fullPage: false,
      instrument: false,
    });
    const initialPng = await readFile(
      join(path, "renders", "screens", "screen-summary.png"),
    );
    const before = await files(path);
    const staging = join(root, name + "-export");
    const sourceBundle = join(root, name + "-components");
    const app = join(root, name + "-relocated");
    const host = join(root, name + "-host");
    const standalone = await workspaces.export(name, {
      action: "write",
      mode: "application",
      entryScreen: "summary",
      output: staging,
    });
    const components = await workspaces.export(name, {
      action: "write",
      mode: "components",
      screen: "invitations",
      output: sourceBundle,
    });
    assert.equal(standalone.status, "exported");
    assert.equal(components.status, "exported");
    assert.deepEqual(await files(path), before);
    assert.equal(
      (await readdir(join(sourceBundle, "src", "screens"))).length,
      1,
    );
    assert.ok(!(await readdir(staging)).includes("node_modules"));
    assert.ok(!(await readdir(staging)).includes("dist"));
    assert.deepEqual(
      await readFile(
        join(sourceBundle, "src", "screens", "screen-invitations.tsx"),
      ),
      await readFile(
        join(path, "src", "generated", "screens", "screen-invitations.tsx"),
      ),
    );
    assert.deepEqual(
      await readFile(join(staging, "src", "theme.ts")),
      await readFile(join(path, "src", "theme.ts")),
    );
    const manifest = JSON.parse(
      await readFile(join(staging, "package.json"), "utf8"),
    );
    const dependencyInfo = JSON.parse(
      await readFile(join(sourceBundle, "dependencies.json"), "utf8"),
    );
    assert.equal(
      dependencyInfo.dependencies["@mui/material"],
      workspace.resolvedMui,
    );
    assert.deepEqual(dependencyInfo.screens[0].navigation.targets, ["summary"]);
    assert.doesNotMatch(
      await readFile(join(staging, "package-lock.json"), "utf8"),
      /node_modules\/(mui-mockup-engine|playwright|ajv)"/,
    );
    assert.equal(manifest.dependencies["@mui/material"], workspace.resolvedMui);
    assert.doesNotMatch(
      await readFile(join(staging, "src", "App.tsx"), "utf8"),
      /mockupReady|URLSearchParams|scenario|data-mockup/,
    );

    // Hide the source workspace and move the application before doing any independent work.
    await rename(path, join(root, name + "-unavailable"));
    await rename(staging, app);
    await build(app);

    await mkdir(join(host, "src"), { recursive: true });
    for (const name of [
      "package.json",
      "package-lock.json",
      "vite.config.ts",
      "tsconfig.json",
      "index.html",
    ]) {
      await cp(join(app, name), join(host, name));
    }
    await cp(join(sourceBundle, "src"), join(host, "src", "mockup"), {
      recursive: true,
    });
    await writeFile(
      join(host, "src", "main.tsx"),
      `
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { CssBaseline, ThemeProvider } from "@mui/material";
import { InvitationsScreen, theme } from "./mockup";
function Host() {
  const [destination, setDestination] = useState("");
  return <ThemeProvider theme={theme}><CssBaseline />
    <InvitationsScreen initialState={{ email: "host@example.test" }} onNavigate={setDestination} />
    <output aria-label="Host destination">{destination}</output>
  </ThemeProvider>;
}
const element = document.getElementById("root");
if (!element) throw new Error("Missing host root");
createRoot(element).render(<Host />);
`,
    );
    await build(host);

    const browser = await launchChromium();
    try {
      const server = await serve(app);
      try {
        const page = await browser.newPage({
          ...browserEnvironment,
          viewport: { width: 900, height: 650 },
        });
        await page.goto(server.url);
        await page
          .getByRole("heading", { name: "Invitation summary" })
          .waitFor();
        await page.evaluate(() => document.fonts.ready.then(() => true));
        assert.deepEqual(
          await page.screenshot(screenshotOptions(false)),
          initialPng,
          "Relocated production output differs from the accepted initial capture.",
        );
        await page.getByRole("button", { name: "Back to invitations" }).click();
        const open = page.getByRole("button", { name: "Open invitation" });
        await open.waitFor();
        assert.equal(
          await open.evaluate((element) => getComputedStyle(element).color),
          dark ? "rgb(145, 183, 255)" : "rgb(36, 87, 167)",
        );
        await open.click();
        const dialog = page.getByRole("dialog");
        await dialog
          .getByRole("textbox", { name: "Email" })
          .fill("developer@example.test");
        await dialog.getByLabel("Send copy").click();
        assert.ok(await dialog.getByLabel("Send copy").isChecked());
        await dialog.getByRole("button", { name: "Send invitation" }).click();
        await page.getByText("Invitation sent").waitFor();
        await page.getByRole("button", { name: "View summary" }).click();
        await page
          .getByRole("heading", { name: "Invitation summary" })
          .waitFor();
        await page.close();
      } finally {
        await server.close();
      }
      const consumer = await serve(host);
      try {
        const page = await browser.newPage();
        await page.goto(consumer.url);
        await page.getByRole("button", { name: "Open invitation" }).click();
        assert.equal(
          await page.getByRole("textbox", { name: "Email" }).inputValue(),
          "host@example.test",
        );
        await page.getByRole("button", { name: "Cancel" }).click();
        await page.getByRole("button", { name: "View summary" }).click();
        await page
          .getByLabel("Host destination")
          .getByText("summary")
          .waitFor();
        await page.close();
      } finally {
        await consumer.close();
      }

      if (selector === "latest") {
        const dev = await serve(app, "dev");
        try {
          const page = await browser.newPage();
          await page.goto(dev.url);
          await page
            .getByRole("heading", { name: "Invitation summary" })
            .waitFor();
          await page.close();
        } finally {
          await dev.close();
        }
      }
    } finally {
      await browser.close();
    }
    console.log(
      `${selector}: MUI ${workspace.resolvedMui} relocated app and independent component host verified; initial screenshot matched`,
    );
  }
  if (selectors.includes("latest")) {
    const name = "static-v1";
    await workspaces.init(name, "latest");
    const path = join(workspaceRoot, name);
    // Application export supplies its own Vite pin without rendering setup.
    await workspaces.spec(name, {
      action: "create",
      file: fixture("mockups/dashboard.json"),
    });
    await workspaces.generation(name, { action: "generate", force: false });
    const before = await files(path);
    const output = join(root, "static-app");
    const result = await workspaces.export(name, {
      action: "write",
      mode: "application",
      output,
    });
    assert.equal(result.status, "exported");
    assert.doesNotMatch(
      await readFile(join(output, "src", "App.tsx"), "utf8"),
      /useState|onNavigate/,
    );
    assert.deepEqual(await files(path), before);
    console.log(
      "static v1: standalone build verified without workspace rendering setup",
    );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
