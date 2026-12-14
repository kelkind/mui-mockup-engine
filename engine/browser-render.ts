import { chromium, type Browser, type Page } from "playwright";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { createRequire } from "node:module";
import type { GeneratedScreen } from "./generation-manifest.ts";
import type { NodeLocation } from "./mockup.ts";
import { CommandError } from "./npm.ts";
import { browserEnvironment } from "./render-config.ts";

export const playwrightVersion: string = createRequire(import.meta.url)(
  "playwright/package.json",
).version;
export const browserInstall = "npx --no-install playwright install chromium";

export interface RenderDiagnostic {
  severity: "error" | "warning";
  code: string;
  message: string;
  url?: string;
}

export class RenderError extends CommandError {
  readonly diagnostics: RenderDiagnostic[];
  constructor(
    code: string,
    message: string,
    diagnostics: RenderDiagnostic[] = [],
    detail?: string,
  ) {
    super(code, message, detail);
    this.diagnostics = diagnostics;
  }
}

export function allowPreviewRequest(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

export function consoleDiagnostic(
  type: string,
  message: string,
): RenderDiagnostic | undefined {
  if (/content security policy|violates the following.*policy/i.test(message)) {
    return { severity: "warning", code: "BLOCKED_RESOURCE", message };
  }
  if (
    type === "warning" ||
    /^warning:/i.test(message) ||
    /MUI:|validateDOMNesting|Each child in a list/i.test(message)
  ) {
    return { severity: "warning", code: "RUNTIME_WARNING", message };
  }
  if (type === "error" && !/^Failed to load resource/i.test(message)) {
    return { severity: "error", code: "CONSOLE_ERROR", message };
  }
}

export interface BrowserCapture {
  png: Buffer;
  diagnostics: RenderDiagnostic[];
  geometry: {
    screenId: string;
    nodeId: string;
    component: string;
    status: "measured" | "hidden" | "unmapped";
    matches: {
      x: number;
      y: number;
      width: number;
      height: number;
      visible: boolean;
      outsideParent?: boolean;
    }[];
  }[];
}

export async function chromiumCached(): Promise<boolean> {
  try {
    await access(chromium.executablePath(), constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function launchChromium(): Promise<Browser> {
  try {
    return await chromium.launch({
      headless: true,
      channel: "chromium",
      timeout: 15000,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
  } catch (error) {
    throw new RenderError(
      "RENDER_BROWSER",
      `Chromium could not start. Install its pinned binary with ${browserInstall}.`,
      [],
      String(error),
    );
  }
}

export function screenshotOptions(fullPage: boolean) {
  return {
    type: "png",
    fullPage,
    animations: "disabled",
    caret: "hide",
    timeout: 15000,
  } as const;
}

async function captureGeometry(
  page: Page,
  id: string,
  locations: readonly NodeLocation[],
) {
  const nodes = locations.map(({ node, parent }) => ({
    nodeId: node.id,
    component: node.component,
    parent: parent?.id,
  }));
  return page.evaluate(
    ({ id, nodes }) => {
      const elements = new Map<string, Element[]>();
      const parents = new Map(nodes.map((node) => [node.nodeId, node.parent]));
      for (const element of document.querySelectorAll("[data-mockup-id]")) {
        const nodeId = element.getAttribute("data-mockup-id");
        if (!nodeId || !parents.has(nodeId)) continue;
        const matches = elements.get(nodeId) ?? [];
        matches.push(element);
        elements.set(nodeId, matches);
      }
      const rounded = (value: number) => Math.round(value * 1000) / 1000;
      return nodes.map(({ nodeId, component, parent }) => {
        while (parent && !elements.has(parent)) parent = parents.get(parent);
        const ancestor = parent ? elements.get(parent) : undefined;
        const matches = (elements.get(nodeId) ?? []).map((element) => {
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            x: rounded(box.x),
            y: rounded(box.y),
            width: rounded(box.width),
            height: rounded(box.height),
            visible: Boolean(
              box.width &&
              box.height &&
              style.visibility === "visible" &&
              style.display !== "none" &&
              Number(style.opacity) !== 0,
            ),
            outsideParent: ancestor
              ? !ancestor.some((container) => container.contains(element))
              : undefined,
          };
        });
        const status = matches.length
          ? matches.some((match) => match.visible)
            ? ("measured" as const)
            : ("hidden" as const)
          : ("unmapped" as const);
        return { screenId: id, nodeId, component, status, matches };
      });
    },
    { id, nodes },
  );
}

export async function captureScreen(
  browser: Browser,
  base: string,
  screen: GeneratedScreen,
  options: { fullPage: boolean; instrument: boolean; scenario?: string },
  nodes: readonly NodeLocation[],
): Promise<BrowserCapture> {
  const context = await browser.newContext({
    ...browserEnvironment,
    viewport: screen.viewport,
    acceptDownloads: false,
  });
  try {
    const page = await context.newPage();
    const url = new URL(base);
    url.searchParams.set("screen", screen.id);
    if (options.scenario !== undefined)
      url.searchParams.set("scenario", options.scenario);
    const origin = url.origin;
    const collected = new Map<string, RenderDiagnostic>();
    const clean = (text: string) =>
      text.replaceAll(origin, "<preview>").slice(0, 2000);
    function add(item: RenderDiagnostic) {
      const value = {
        ...item,
        message: clean(item.message),
        url: item.url && clean(item.url),
      };
      collected.set(JSON.stringify(value), value);
    }
    const diagnostics = () =>
      [...collected]
        .sort(([a], [b]) => (a < b ? -1 : Number(a > b)))
        .map(([, item]) => item);
    const resourceError = (type: string) =>
      type === "script" || type === "document" || type === "stylesheet";
    await context.route("**/*", async (route) => {
      const target = route.request().url();
      if (allowPreviewRequest(target, origin)) await route.continue();
      else {
        add({
          severity: "warning",
          code: "BLOCKED_RESOURCE",
          message: "Non-preview request blocked.",
          url: target,
        });
        await route.abort("blockedbyclient");
      }
    });
    page.on("console", (event) => {
      const item = consoleDiagnostic(event.type(), event.text());
      if (item) add(item);
    });
    page.on("pageerror", (error) =>
      add({ severity: "error", code: "PAGE_ERROR", message: error.message }),
    );
    page.on("requestfailed", (request) => {
      if (allowPreviewRequest(request.url(), origin))
        add({
          severity: resourceError(request.resourceType()) ? "error" : "warning",
          code: "REQUEST_FAILED",
          message: request.failure()?.errorText ?? "Resource request failed.",
          url: request.url(),
        });
    });
    page.on("response", (response) => {
      if (response.status() >= 400)
        add({
          severity: resourceError(response.request().resourceType())
            ? "error"
            : "warning",
          code: "RESOURCE_HTTP",
          message: `HTTP ${response.status()}`,
          url: response.url(),
        });
    });

    try {
      const response = await page.goto(url.href, {
        waitUntil: "domcontentloaded",
        timeout: 15000,
      });
      if (!response?.ok()) throw new Error("Preview document did not load");
      await page.waitForFunction(
        ({ id, scenario }) =>
          document.documentElement.dataset.mockupReady === id &&
          (!scenario ||
            document.documentElement.dataset.mockupScenario === scenario),
        { id: screen.id, scenario: options.scenario },
        { timeout: 10000 },
      );
      await page.waitForFunction(
        () =>
          document.fonts.status === "loaded" &&
          Array.from(document.images).every(
            (image) => image.complete || image.loading === "lazy",
          ),
        undefined,
        { timeout: 10000 },
      );
      await page.evaluate(async () => {
        window.scrollTo(0, 0);
        await new Promise<void>((done, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("No stable animation frame")),
            3000,
          );
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              clearTimeout(timeout);
              done();
            }),
          );
        });
      });
    } catch (error) {
      throw new RenderError(
        "RENDER_READY",
        `Screen "${screen.id}" failed browser readiness checks.`,
        diagnostics(),
        clean(String(error)),
      );
    }
    if (diagnostics().some(({ severity }) => severity === "error")) {
      throw new RenderError(
        "RENDER_RUNTIME",
        `Screen "${screen.id}" has browser runtime errors.`,
        diagnostics(),
      );
    }

    const png = await page.screenshot(screenshotOptions(options.fullPage));
    const status = await page.evaluate(() => ({
      images: Array.from(document.images)
        .filter((image) => !image.complete || !image.naturalWidth)
        .map((image) => ({
          url: image.currentSrc || image.src,
          pending: !image.complete,
        })),
      horizontal: document.documentElement.scrollWidth - innerWidth,
      vertical: document.documentElement.scrollHeight - innerHeight,
      ready: document.documentElement.dataset.mockupReady,
      scenario: document.documentElement.dataset.mockupScenario,
    }));
    for (const image of status.images)
      add({
        severity: "warning",
        code: image.pending ? "IMAGE_UNRESOLVED" : "IMAGE_MISSING",
        message: "Image has no loaded pixels.",
        url: image.url,
      });
    if (status.horizontal > 0)
      add({
        severity: "warning",
        code: "OVERFLOW_X",
        message: `Document extends ${status.horizontal}px beyond the viewport width.`,
      });
    if (status.vertical > 0)
      add({
        severity: "warning",
        code: "OVERFLOW_Y",
        message: `Document extends ${status.vertical}px beyond the viewport height.`,
      });
    const geometry = options.instrument
      ? await captureGeometry(page, screen.id, nodes)
      : [];
    if (
      status.ready !== screen.id ||
      (options.scenario !== undefined &&
        status.scenario !== options.scenario) ||
      diagnostics().some(({ severity }) => severity === "error")
    ) {
      throw new RenderError(
        "RENDER_RUNTIME",
        `Screen "${screen.id}" became invalid during capture.`,
        diagnostics(),
      );
    }
    return { png, diagnostics: diagnostics(), geometry };
  } finally {
    await context.close();
  }
}
