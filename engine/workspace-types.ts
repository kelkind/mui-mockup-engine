import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import ts from "typescript";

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
  const read = host.getSourceFile.bind(host);
  const resolveModule = ts.createModuleResolutionCache(
    host.getCurrentDirectory(),
    host.getCanonicalFileName,
    options,
  );

  return {
    async resolvesLocalDeclaration(
      moduleName: string,
      directory: string,
      containingFile = file,
    ) {
      const resolved = ts.resolveModuleName(
        moduleName,
        containingFile,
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
      const virtualDirectories = new Set<string>();
      for (const name of files.keys()) {
        for (
          let directory = dirname(name);
          !virtualDirectories.has(directory);
          directory = dirname(directory)
        ) {
          virtualDirectories.add(directory);
        }
      }
      const fileExists = host.fileExists.bind(host);
      const readFile = host.readFile.bind(host);
      const directoryExists = host.directoryExists?.bind(host);
      host.fileExists = (name) => files.has(name) || fileExists(name);
      host.readFile = (name) => files.get(name) ?? readFile(name);
      host.directoryExists = (name) =>
        virtualDirectories.has(name) || Boolean(directoryExists?.(name));
      host.getSourceFile = (name, languageVersion, onError, fresh) => {
        const text = files.get(name);
        return text === undefined
          ? read(name, languageVersion, onError, fresh)
          : ts.createSourceFile(name, text, languageVersion);
      };
      return ts.createProgram([...files.keys()], options, host);
    },
  };
}
