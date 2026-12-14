import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { promisify } from "node:util";
import ts from "typescript";
import { at } from "./json-validation.ts";
import { mockupNodes, type Mockup } from "./mockup.ts";
import type { GeneratedScreen } from "./generation-manifest.ts";
import type { RenderSnapshot } from "./preview.ts";
import { CommandError, installFlags, type RunNpm } from "./npm.ts";
import {
  componentHarness,
  exportJson,
  type ExportMode,
  type prepareExportSource,
} from "./export-source.ts";
import { jsonObject, readRegular, stat } from "./workspace-files.ts";
import { lockResolutionChanges, readLock } from "./workspace-pins.ts";
import { installedPackage } from "./workspace-types.ts";

type ExportSource = Awaited<ReturnType<typeof prepareExportSource>>;
const execute = promisify(execFile);
const enginePackages = new Set([
  "mui-mockup-engine",
  "playwright",
  "playwright-core",
  "@playwright/test",
  "ajv",
  "vitest",
]);

export function auditExportSources(
  files: ReadonlyMap<string, string | Buffer>,
  allowed: readonly string[],
) {
  const direct = new Set(allowed);
  const sourceError = (path: string, message: string): never => {
    throw new CommandError(
      "EXPORT_SOURCE",
      `Cannot export ${path}. ${message}`,
    );
  };
  for (const [path, content] of files) {
    if (!/\.tsx?$/.test(path)) continue;
    const source = ts.createSourceFile(
      path,
      content.toString(),
      ts.ScriptTarget.ES2022,
      true,
    );
    function inspect(node: ts.Node): void {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier
      ) {
        if (!ts.isStringLiteral(node.moduleSpecifier))
          return sourceError(path, "Invalid module specifier.");
        const target = node.moduleSpecifier.text;
        if (target.startsWith("./") || target.startsWith("../")) {
          const resolved = posix.normalize(
            posix.join(posix.dirname(path), target),
          );
          if (
            resolved.startsWith("../") ||
            ![
              resolved,
              resolved + ".ts",
              resolved + ".tsx",
              resolved + "/index.ts",
            ].some((file) => files.has(file))
          ) {
            return sourceError(
              path,
              `Local import "${target}" is outside the exported source set.`,
            );
          }
        } else {
          const pkg = target
            .split("/")
            .slice(0, target.startsWith("@") ? 2 : 1)
            .join("/");
          if (!direct.has(pkg) || enginePackages.has(pkg))
            return sourceError(
              path,
              `Dependency "${target}" is outside the native package set.`,
            );
        }
      }
      if (
        ts.isJsxAttribute(node) &&
        node.name.getText(source) === "data-mockup-id"
      ) {
        return sourceError(path, "Preview instrumentation cannot be exported.");
      }
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === "require"))
      ) {
        return sourceError(path, "Dynamic module loading cannot be exported.");
      }
      ts.forEachChild(node, inspect);
    }
    inspect(source);
  }
}

export function auditPortableAssets(
  document: Mockup,
  screens: readonly GeneratedScreen[],
  theme: unknown,
) {
  const selected = new Set(screens.map(({ id }) => id));
  const issues: string[] = [];
  const assetKeys = new Set(["src", "srcset", "poster"]);
  const styleKeys = new Set([
    "sx",
    "style",
    "styleoverrides",
    "variants",
    "backgroundimage",
    "content",
    "maskimage",
  ]);
  function audit(value: unknown, path: string, css: boolean) {
    if (typeof value === "string") {
      if (css && /(?:\b(?:url|image-set)\s*\(|@import\b)/i.test(value))
        issues.push(path);
      return;
    }
    if (value === null || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      const next = at(path, key);
      const name = key.toLowerCase();
      if (
        (assetKeys.has(name) && typeof child === "string" && child.trim()) ||
        (css && /^@import\b/i.test(name))
      )
        issues.push(next);
      else audit(child, next, css || styleKeys.has(name));
    }
  }
  for (const { node, path } of mockupNodes(document)) {
    const index = Number(path.split("/")[2]);
    if (selected.has(document.screens[index].id))
      audit(node.props, at(path, "props"), false);
  }
  audit(theme, "/theme", false);
  if (issues.length)
    throw new CommandError(
      "EXPORT_ASSETS",
      "The selected source references assets that are outside the portable export. Revise the mockup to use self-contained native components before exporting.",
      [...new Set(issues)].join("\n"),
    );
}

function mapsMatch(expected: Record<string, unknown>, value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = Object.entries(value);
  return (
    actual.length === Object.keys(expected).length &&
    actual.every(
      ([key, pin]) => Object.hasOwn(expected, key) && expected[key] === pin,
    )
  );
}

async function verifiedLock(
  scratch: string,
  manifest: ExportSource["manifest"],
  native: RenderSnapshot["pins"],
) {
  const lock = await readLock(join(scratch, "package-lock.json"), native);
  const parsed = jsonObject(lock, "package-lock.json");
  const nodes = parsed.packages as Record<
    string,
    {
      name?: string;
      version?: string;
      dependencies?: unknown;
      devDependencies?: unknown;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    }
  >;
  const root = nodes[""];
  if (
    parsed.lockfileVersion !== 3 ||
    parsed.name !== manifest.name ||
    parsed.version !== manifest.version ||
    !root ||
    root.name !== manifest.name ||
    root.version !== manifest.version ||
    !mapsMatch(manifest.dependencies, root.dependencies) ||
    !mapsMatch(manifest.devDependencies, root.devDependencies) ||
    Object.entries(manifest.devDependencies).some(
      ([key, version]) => nodes["node_modules/" + key]?.version !== version,
    ) ||
    Object.entries(nodes).some(
      ([path, entry]) =>
        path &&
        (enginePackages.has(entry.name ?? "") ||
          /(?:^|\/)node_modules\/(?:mui-mockup-engine|playwright|playwright-core|@playwright\/test|ajv|vitest)$/.test(
            path,
          )),
    )
  ) {
    throw new CommandError(
      "EXPORT_LOCK",
      "The generated lockfile does not match the standalone dependency pins.",
    );
  }
  return { lock, nodes };
}

async function writeStage(
  directory: string,
  files: ReadonlyMap<string, string | Buffer>,
) {
  for (const [name, content] of files) {
    const file = join(directory, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, { flag: "wx" });
  }
}

async function runTool(
  scratch: string,
  entry: string,
  args: string[],
  code: string,
  message: string,
) {
  await readRegular(entry);
  try {
    await execute(process.execPath, [entry, ...args], {
      cwd: scratch,
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, NODE_PATH: "", NODE_OPTIONS: "" },
    });
  } catch (error) {
    const failure = error as {
      stderr?: string;
      stdout?: string;
      message?: string;
    };
    throw new CommandError(
      code,
      message,
      [failure.stdout, failure.stderr].filter(Boolean).join("\n").trim() ||
        failure.message,
    );
  }
}

export async function verifyExport(
  source: ExportSource,
  snapshot: RenderSnapshot,
  seed: Buffer,
  mode: ExportMode,
  npm: RunNpm,
) {
  const scratch = await mkdtemp(
    join(await realpath(tmpdir()), "mui-export-check-"),
  );
  try {
    for (let dir = dirname(scratch); ; dir = dirname(dir)) {
      if (await stat(join(dir, "node_modules"))) {
        throw new CommandError(
          "EXPORT_ISOLATION",
          "The validation temporary directory has ancestor dependencies. Set an isolated TMPDIR.",
        );
      }
      if (dirname(dir) === dir) break;
    }
    const files = new Map<string, string | Buffer>(source.files);
    if (mode === "components") {
      const harness = await componentHarness(
        source.contracts.find((screen) => screen.navigation) ??
          source.contracts[0],
      );
      for (const [file, content] of harness) files.set(file, content);
      files.set("package.json", exportJson(source.manifest));
    }
    files.set("package-lock.json", seed);
    auditExportSources(files, [
      ...Object.keys(source.manifest.dependencies),
      "vite",
    ]);
    await writeStage(scratch, files);

    async function install(args: string[]) {
      try {
        await npm(args, scratch);
      } catch (error) {
        const detail =
          error instanceof CommandError
            ? (error.detail ?? error.message)
            : String(error);
        throw new CommandError(
          "EXPORT_DEPENDENCIES",
          "Independent npm verification failed. Use registry access or a complete npm cache and retry at a new destination.",
          detail,
        );
      }
    }
    await install([
      "install",
      "--package-lock-only",
      "--package-lock=true",
      ...installFlags,
    ]);
    const planned = await verifiedLock(scratch, source.manifest, snapshot.pins);
    await install(["ci", ...installFlags]);
    if (
      !(await readRegular(join(scratch, "package-lock.json"))).equals(
        planned.lock,
      ) ||
      !(await readRegular(join(scratch, "package.json"))).equals(
        Buffer.from(exportJson(source.manifest)),
      )
    ) {
      throw new CommandError(
        "EXPORT_LOCK",
        "npm ci changed the standalone package files.",
      );
    }

    const installed = new Map(
      await Promise.all(
        Object.entries({
          ...source.manifest.dependencies,
          ...source.manifest.devDependencies,
        }).map(
          async ([name, version]) =>
            [name, await installedPackage(scratch, name, version)] as const,
        ),
      ),
    );
    await runTool(
      scratch,
      join(installed.get("typescript")!, "bin", "tsc"),
      ["--noEmit"],
      "EXPORT_TYPE",
      "The independent export did not pass strict TypeScript checking.",
    );
    await runTool(
      scratch,
      join(installed.get("vite")!, "bin", "vite.js"),
      ["build"],
      "EXPORT_BUILD",
      "The independent export did not produce a Vite build.",
    );
    await readRegular(join(scratch, "dist", "index.html"));
    if (
      !(await readRegular(join(scratch, "package-lock.json"))).equals(
        planned.lock,
      )
    ) {
      throw new CommandError(
        "EXPORT_LOCK",
        "The verification build changed the standalone lockfile.",
      );
    }

    // Verify the exact source and config bytes that will be published.
    for (const [name, content] of source.files) {
      if (
        !(await readRegular(join(scratch, name))).equals(Buffer.from(content))
      ) {
        throw new CommandError(
          "EXPORT_SOURCE",
          `The verification process changed "${name}".`,
        );
      }
    }
    const peerRequirements = Object.fromEntries(
      Object.keys(source.manifest.dependencies).flatMap((name) => {
        const entry = planned.nodes["node_modules/" + name];
        return entry?.peerDependencies
          ? [
              [
                name,
                {
                  ranges: entry.peerDependencies,
                  optional: Object.entries(entry.peerDependenciesMeta ?? {})
                    .filter(([, meta]) => meta.optional)
                    .map(([name]) => name)
                    .sort(),
                },
              ],
            ]
          : [];
      }),
    );
    return {
      lock: planned.lock,
      peerRequirements,
      changedResolutions: lockResolutionChanges(seed, planned.lock),
      validation: {
        sourceStructure: "passed",
        dependencyInstall: "passed",
        typecheck: "passed",
        productionBuild: "passed",
        buildTarget:
          mode === "application"
            ? "application"
            : "independent-component-harness",
        browser: "not-run",
      },
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
