import ts from "typescript";
import { expect, test } from "vitest";
import {
  assertCompilerSources,
  virtualCompilerHost,
} from "../engine/workspace-types.ts";

const options: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  noLib: true,
  types: [],
};

function hostAt(cwd: string, caseSensitive: boolean): ts.CompilerHost {
  return {
    ...ts.createCompilerHost(options),
    getCurrentDirectory: () => cwd,
    useCaseSensitiveFileNames: () => caseSensitive,
    getCanonicalFileName: (name) => (caseSensitive ? name : name.toLowerCase()),
    getSourceFile: () => undefined,
    directoryExists: () => false,
    fileExists: () => false,
    readFile: () => undefined,
  };
}

test("Windows virtual roots and imports use one identity across slashes, casing, and spaces", () => {
  const base = hostAt("C:/Workspace With Spaces", false);
  const theme = "export const theme = { spacing: 8 };";
  const screen =
    'import { theme } from "../theme"; export const spacing = theme.spacing;';
  const files = new Map([
    ["C:\\Workspace With Spaces\\src\\theme.ts", theme],
    ["src/generated/screen.tsx", screen],
  ]);
  const oldHost = {
    ...base,
    getSourceFile: (
      name: string,
      target: ts.ScriptTarget | ts.CreateSourceFileOptions,
    ) => {
      const text = files.get(name);
      return text === undefined
        ? undefined
        : ts.createSourceFile(name, text, target);
    },
  };
  const original = ts.createProgram([...files.keys()], options, oldHost);
  expect(() => assertCompilerSources(original, "THEME_ENVIRONMENT")).toThrow(
    expect.objectContaining({
      code: "THEME_ENVIRONMENT",
      detail: expect.stringContaining("TS6053"),
    }),
  );

  const { host, roots } = virtualCompilerHost(base, files);
  expect(roots).toEqual([
    "C:/Workspace With Spaces/src/theme.ts",
    "C:/Workspace With Spaces/src/generated/screen.tsx",
  ]);
  const alternate = "c:/workspace with spaces/src/./THEME.ts";
  expect(host.fileExists(alternate)).toBe(true);
  expect(host.readFile(alternate)).toBe(theme);
  expect(
    host.directoryExists?.("c:\\WORKSPACE WITH SPACES\\src\\generated"),
  ).toBe(true);
  expect(host.realpath?.(alternate)).toBe(roots[0]);
  expect(host.getSourceFile(alternate, ts.ScriptTarget.ES2022)?.text).toBe(
    theme,
  );

  const program = ts.createProgram(roots, options, host);
  expect(() =>
    assertCompilerSources(program, "THEME_ENVIRONMENT"),
  ).not.toThrow();
  expect(program.getSourceFile(alternate)?.text).toBe(theme);
  expect(
    program
      .getSemanticDiagnostics(program.getSourceFile(roots[1]))
      .map(({ code }) => code),
  ).toEqual([]);
});

test.each([false, true])(
  "POSIX lookup follows the compiler host's case policy (%s)",
  (caseSensitive) => {
    const base = hostAt("/workspace with spaces", caseSensitive);
    const { host } = virtualCompilerHost(
      base,
      new Map([["src/Theme.ts", "export {};"]]),
    );
    expect(host.readFile("/workspace with spaces/src/Theme.ts")).toBe(
      "export {};",
    );
    expect(host.fileExists("/workspace with spaces/src/theme.ts")).toBe(
      !caseSensitive,
    );
    expect(host.fileExists("/workspace with spaces/src\\Theme.ts")).toBe(false);
  },
);

test("a Windows drive letter aliases independently of filename casing", () => {
  const base = hostAt("C:/Workspace", true);
  const { host } = virtualCompilerHost(
    base,
    new Map([["c:\\Workspace\\Theme.ts", "export {};"]]),
  );
  expect(host.fileExists("C:/Workspace/Theme.ts")).toBe(true);
  expect(host.fileExists("c:/Workspace/theme.ts")).toBe(false);
});
