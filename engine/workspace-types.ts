import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, posix, relative, win32 } from "node:path";
import ts from "typescript";
import { CommandError } from "./npm.ts";

export async function installedPackage(
  workspace: string,
  name: string,
  version: string,
): Promise<string> {
  let path = join(workspace, "node_modules");
  for (const segment of ["", ...name.split("/")]) {
    path = join(path, segment);
    if (!(await lstat(path)).isDirectory()) {
      throw new Error(`Expected a real package directory at ${path}.`);
    }
  }
  const manifest = join(path, "package.json");
  if (!(await lstat(manifest)).isFile())
    throw new Error(`Expected a regular file at ${manifest}.`);
  const installed = JSON.parse(await readFile(manifest, "utf8"));
  if (installed.name !== name || installed.version !== version) {
    throw new Error(
      `Expected ${name}@${version}, found ${installed.name}@${installed.version}.`,
    );
  }
  return realpath(path);
}

export function includesPath(directory: string, path: string): boolean {
  const child = relative(directory, path);
  return Boolean(
    child &&
    child !== ".." &&
    !child.startsWith("../") &&
    !child.startsWith("..\\") &&
    !isAbsolute(child),
  );
}

function compilerPaths(host: ts.CompilerHost) {
  const cwd = host.getCurrentDirectory();
  const windows = /^(?:[a-z]:|[\\/]{2})/i.test(cwd);
  const path = windows ? win32 : posix;
  const absolute = (name: string) => {
    const resolved = path.resolve(cwd, name);
    return windows
      ? resolved
          .replaceAll("\\", "/")
          .replace(/^[a-z](?=:)/, (drive) => drive.toUpperCase())
      : resolved;
  };
  return {
    absolute,
    key: (name: string) => host.getCanonicalFileName(absolute(name)),
    dirname: path.dirname,
  };
}

export function virtualCompilerHost(
  base: ts.CompilerHost,
  sources: ReadonlyMap<string, string>,
) {
  const paths = compilerPaths(base);
  const roots = [...sources.keys()].map(paths.absolute);
  const files = new Map<string, { name: string; text: string }>();
  const directories = new Set<string>();
  for (const [input, text] of sources) {
    const name = paths.absolute(input);
    const key = paths.key(name);
    if (files.has(key))
      throw new CommandError(
        "COMPILER_SOURCE",
        `Duplicate virtual source: ${name}`,
      );
    files.set(key, { name, text });
    for (
      let directory = paths.dirname(name);
      ;
      directory = paths.dirname(directory)
    ) {
      const key = paths.key(directory);
      if (directories.has(key)) break;
      directories.add(key);
    }
  }
  const host: ts.CompilerHost = {
    ...base,
    getCanonicalFileName: paths.key,
    fileExists: (name) => files.has(paths.key(name)) || base.fileExists(name),
    readFile: (name) => files.get(paths.key(name))?.text ?? base.readFile(name),
    directoryExists: (name) =>
      directories.has(paths.key(name)) || Boolean(base.directoryExists?.(name)),
    realpath: (name) =>
      files.get(paths.key(name))?.name ??
      base.realpath?.(name) ??
      paths.absolute(name),
    getSourceFile: (name, languageVersion, onError, fresh) => {
      const source = files.get(paths.key(name));
      return source
        ? ts.createSourceFile(source.name, source.text, languageVersion)
        : base.getSourceFile(name, languageVersion, onError, fresh);
    },
  };
  return { host, roots };
}

export function assertCompilerSources(program: ts.Program, code: string) {
  if (program.getOptionsDiagnostics().some(({ code }) => code === 6053))
    throw new CommandError(
      code,
      "TypeScript could not load required source files.",
      ts
        .getPreEmitDiagnostics(program)
        .map(
          ({ code, messageText }) =>
            `TS${code}: ${ts.flattenDiagnosticMessageText(messageText, "\n")}`,
        )
        .join("\n"),
    );
}

export function workspaceCompiler(file: string, jsx?: ts.JsxEmit) {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    jsx,
  };
  const host = ts.createCompilerHost(options);
  const paths = compilerPaths(host);
  const resolveModule = ts.createModuleResolutionCache(
    host.getCurrentDirectory(),
    paths.key,
    options,
  );

  return {
    pathKey: paths.key,
    async resolvesLocalDeclaration(
      moduleName: string,
      directory: string,
      containingFile = file,
    ) {
      const resolved = ts.resolveModuleName(
        moduleName,
        paths.absolute(containingFile),
        options,
        host,
        resolveModule,
      ).resolvedModule;
      if (!resolved || !/\.d\.[cm]?ts$/.test(resolved.resolvedFileName))
        return false;
      const declaration = await realpath(resolved.resolvedFileName).catch(
        () => undefined,
      );
      return Boolean(declaration && includesPath(directory, declaration));
    },
    program(source: string | ReadonlyMap<string, string>) {
      const files =
        typeof source === "string" ? new Map([[file, source]]) : source;
      const virtual = virtualCompilerHost(host, files);
      return ts.createProgram(virtual.roots, options, virtual.host);
    },
  };
}
