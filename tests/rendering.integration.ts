import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium } from "../engine/browser-render.ts";
import { currentGeneration } from "../engine/generation.ts";
import { parseMockup } from "../engine/mockup.ts";
import { runNpm } from "../engine/npm.ts";
import { startPreview } from "../engine/preview.ts";
import {
  parseRenderManifest,
  pngDimensions,
} from "../engine/render-manifest.ts";
import { Workspaces } from "../engine/workspaces.ts";

const root = await mkdtemp(join(tmpdir(), "mui-render-integration-"));
const workspaces = new Workspaces(root, runNpm);
const fixture = (path: string) =>
  fileURLToPath(new URL(`../../tests/fixtures/${path}`, import.meta.url));
const demoOutput =
  process.env.MUI_KEEP_RENDER_DEMOS === "1"
    ? resolve("artifacts/rendering-demo")
    : undefined;
const demos = new Map<string, Buffer>();

async function verifyForeground(name: string) {
  const cli = fileURLToPath(new URL("../engine/cli.js", import.meta.url));
  // Windows can terminate a child directly on kill("SIGTERM"). Ask the CLI
  // to take its graceful SIGINT path so it awaits the Vite worker and cleanup.
  const shutdown = `data:text/javascript,${encodeURIComponent(
    'process.once("message", () => { process.channel?.unref(); process.emit("SIGINT"); });',
  )}`;
  const child = fork(cli, ["preview", name, "--screen", "invite"], {
    execArgv: ["--import", shutdown],
    env: { ...process.env, MUI_WORKSPACES_DIR: root },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const exited = once(child, "close");
  const stream = createInterface({ input: child.stdout! });
  let stderr = "";
  child.stderr!.on("data", (chunk) => {
    stderr += String(chunk);
  });
  let url: string | undefined;
  try {
    const [line] = await Promise.race([
      once(stream, "line", { signal: AbortSignal.timeout(70_000) }),
      exited.then(() => {
        throw new Error(`Preview exited before readiness: ${stderr}`);
      }),
    ]);
    const result = JSON.parse(String(line));
    assert.equal(result.status, "serving");
    url = String(result.url);
    assert.equal(new URL(url).searchParams.get("screen"), "invite");
    assert.equal((await fetch(url)).status, 200);
  } finally {
    stream.close();
    if (child.connected) child.send("stop");
    const timeout = setTimeout(() => child.kill("SIGTERM"), 15000);
    try {
      const [code] = await exited;
      assert.equal(code, 0, stderr);
    } finally {
      clearTimeout(timeout);
    }
  }
  if (url) await assert.rejects(fetch(url));
}

try {
  for (const selector of ["5", "7", "latest"]) {
    const name = `mui-${selector}`;
    const path = join(root, name);
    const initial = await workspaces.init(name, selector);
    const setup = await workspaces.rendering(name, { action: "setup" });
    assert.equal(setup?.status, "provisioned");
    assert.deepEqual(
      (await workspaces.inspect(name)).dependencies,
      initial.dependencies,
    );
    const dark = selector === "latest";
    await workspaces.theme(name, {
      action: "apply",
      file: fixture(dark ? "themes/dark.json" : "themes/light.json"),
    });
    const document = parseMockup(
      await readFile(fixture("mockups/employee-directory.json"), "utf8"),
    );
    document.screens[0].root.children?.push({
      id: "responsive-layout",
      component: "Grid",
      props:
        selector === "5" ? { item: true, xs: 6 } : { size: { xs: 12, md: 6 } },
      children: [
        {
          id: "availability-action",
          component: "Button",
          props: selector === "5" ? { disabled: true } : { loading: true },
          children: ["Availability"],
        },
      ],
    });
    document.screens.push({
      id: "resources",
      name: "Resources",
      viewport: { width: 600, height: 400 },
      root: {
        id: "external-avatar",
        component: "Avatar",
        props: {
          src: "https://example.invalid/image.png",
          alt: "Unavailable avatar",
        },
      },
    });
    const file = join(root, name + ".json");
    await writeFile(file, JSON.stringify(document) + "\n");
    await workspaces.spec(name, { action: "create", file });
    await workspaces.generation(name, { action: "generate", force: false });

    const authority = [
      "package.json",
      "package-lock.json",
      "workspace.json",
      "theme.json",
      "src/theme.ts",
      "spec/mockup.json",
      "src/generated/manifest.json",
    ];
    const preserve = () =>
      Promise.all(authority.map((name) => readFile(join(path, name))));
    const before = await preserve();
    const render = (settings: { screen?: string; instrument?: boolean } = {}) =>
      workspaces.rendering(name, {
        action: "render",
        fullPage: false,
        instrument: true,
        ...settings,
      });
    await render();
    const manifest = parseRenderManifest(
      await readFile(join(path, "renders", "manifest.json")),
    );
    assert.equal(manifest.screens.length, 3);
    for (const record of manifest.screens) {
      const screenshot = await readFile(
        join(path, "renders", record.screenshot.file),
      );
      assert.deepEqual(pngDimensions(screenshot), record.viewport);
      if (dark && record.id === "invite")
        demos.set("dark-invite.png", screenshot);
      if (selector === "7" && record.id === "employees")
        demos.set("light-employees.png", screenshot);
    }
    const directory = manifest.screens.find(({ id }) => id === "employees")!;
    const invite = manifest.screens.find(({ id }) => id === "invite")!;
    const resource = manifest.screens.find(({ id }) => id === "resources")!;
    assert.ok(resource.diagnostics.codes.includes("BLOCKED_RESOURCE"));
    const metadata = JSON.parse(
      await readFile(join(path, "renders", directory.metadata.file), "utf8"),
    );
    assert.ok(
      metadata.geometry.some(
        (item: { nodeId: string; status: string }) =>
          item.nodeId === "employee-table" && item.status === "measured",
      ),
    );
    assert.ok(
      metadata.geometry.some(
        (item: { nodeId: string; status: string }) =>
          item.nodeId === "add-employee-icon" && item.status === "measured",
      ),
    );

    const employeePng = await readFile(
      join(path, "renders", directory.screenshot.file),
    );
    const inviteBytes = await readFile(
      join(path, "renders", invite.screenshot.file),
    );
    await render({ screen: "employees", instrument: false });
    assert.deepEqual(
      await readFile(join(path, "renders", directory.screenshot.file)),
      employeePng,
      "Preview instrumentation changed representative layout pixels",
    );
    await render({ screen: "employees" });
    assert.deepEqual(
      await readFile(join(path, "renders", directory.screenshot.file)),
      employeePng,
    );
    assert.deepEqual(
      await readFile(join(path, "renders", invite.screenshot.file)),
      inviteBytes,
    );
    assert.equal(
      (await workspaces.rendering(name, { action: "inspect" }))?.status,
      "current",
    );

    const snapshot = await currentGeneration(
      path,
      async () => initial.dependencies,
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
        await page.goto(preview.url + "?screen=employees");
        await page
          .getByRole("heading", { name: "Employee directory" })
          .waitFor();
        assert.equal(await page.getByRole("table").count(), 1);
        assert.equal(
          await page
            .getByRole("button", { name: "Add employee" })
            .locator("svg")
            .count(),
          1,
        );
        if (dark)
          assert.equal(
            await page
              .locator("body")
              .evaluate((body) => getComputedStyle(body).backgroundColor),
            "rgb(20, 24, 32)",
          );
        else
          assert.equal(
            await page
              .getByRole("button", { name: "Add employee" })
              .evaluate((button) => getComputedStyle(button).backgroundColor),
            "rgb(36, 87, 167)",
          );
        await page.goto(preview.url + "?screen=invite");
        await page.getByRole("dialog").waitFor();
        assert.equal(
          await page.getByRole("heading", { name: "Invite employee" }).count(),
          1,
        );
      } finally {
        await browser.close();
      }
    } finally {
      await preview.close();
    }
    await assert.rejects(fetch(preview.url));
    if (dark) {
      await verifyForeground(name);
      await workspaces.rendering(name, {
        action: "render",
        screen: "resources",
        fullPage: true,
        instrument: true,
      });
      const manifestAfter = parseRenderManifest(
        await readFile(join(path, "renders", "manifest.json")),
      );
      assert.equal(
        manifestAfter.screens.find(({ id }) => id === "resources")?.mode,
        "full-page",
      );
    }
    assert.deepEqual(await preserve(), before);
    console.log(
      `${selector}: captured and verified native MUI ${initial.resolvedMui}, ${dark ? "dark" : "light"} theme, ${"changedResolutions" in setup ? setup.changedResolutions.length : "unknown"} prior transitive resolutions changed`,
    );
  }
  if (demoOutput) {
    await mkdir(demoOutput, { recursive: true });
    await Promise.all(
      [...demos].map(([name, screenshot]) =>
        writeFile(join(demoOutput, name), screenshot),
      ),
    );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
