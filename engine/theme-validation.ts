import { spawnSync } from "node:child_process";
import { join } from "node:path";
import ts from "typescript";
import { CommandError } from "./npm.ts";
import {
  assertCompilerSources,
  installedPackage,
  workspaceCompiler,
} from "./workspace-types.ts";
import { themeJson, themeSource, type ThemeConfig } from "./theme-config.ts";

const styles = "@mui/material/styles";

const runtime = `
const { readFileSync, realpathSync } = require("node:fs");
const { relative, isAbsolute } = require("node:path");
const config = JSON.parse(readFileSync(0, "utf8"));
let createTheme;
try {
  const entry = realpathSync(require.resolve("@mui/material/styles"));
  const local = relative(process.argv[1], entry);
  if (!local || local.startsWith("..") || isAbsolute(local)) {
    throw new Error("MUI styles resolved outside the installed workspace package");
  }
  ({ createTheme } = require(entry));
  if (typeof createTheme !== "function") throw new Error("Missing MUI createTheme export");
} catch (error) {
  console.error(error);
  process.exit(2);
}
try {
  createTheme(config);
} catch (error) {
  console.error(error);
  process.exit(3);
}
`;

export async function validateInstalledTheme(
  workspace: string,
  version: string,
  config: ThemeConfig,
): Promise<string[]> {
  let mui: string;
  try {
    mui = await installedPackage(workspace, "@mui/material", version);
  } catch (error) {
    throw new CommandError(
      "THEME_ENVIRONMENT",
      "Cannot verify pinned MUI. Restore workspace dependencies.",
      String(error),
    );
  }

  const file = join(workspace, "src", "theme.ts");
  const compiler = workspaceCompiler(file);
  if (!(await compiler.resolvesLocalDeclaration(styles, mui))) {
    throw new CommandError(
      "THEME_ENVIRONMENT",
      "Cannot resolve local MUI ThemeOptions declarations. Restore workspace dependencies.",
    );
  }

  const program = compiler.program(themeSource(config));
  assertCompilerSources(program, "THEME_ENVIRONMENT");
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length) {
    const detail = diagnostics
      .map(({ file, start, code, messageText }) => {
        const position =
          file && start !== undefined
            ? file.getLineAndCharacterOfPosition(start)
            : undefined;
        const where = position
          ? `src/theme.ts:${position.line + 1}:${position.character + 1}: `
          : "";
        return `${where}TS${code}: ${ts.flattenDiagnosticMessageText(messageText, "\n")}`;
      })
      .join("\n");
    throw new CommandError(
      "THEME_TYPE",
      `Theme options are incompatible with @mui/material@${version}.`,
      detail,
    );
  }

  const result = spawnSync(
    process.execPath,
    ["--input-type=commonjs", "-e", runtime, mui],
    {
      cwd: workspace,
      input: themeJson(config),
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      timeout: 15_000,
      env: { ...process.env, NODE_OPTIONS: "", NODE_PATH: "" },
    },
  );
  if (result.status !== 0) {
    const failedConstruction = result.status === 3;
    throw new CommandError(
      failedConstruction ? "THEME_RUNTIME" : "THEME_ENVIRONMENT",
      failedConstruction
        ? "Native MUI createTheme rejected the configuration."
        : "Unable to execute native MUI createTheme. Check workspace dependencies.",
      result.error?.message ||
        result.stderr?.trim() ||
        result.signal ||
        undefined,
    );
  }
  return result.stderr.trim() ? [result.stderr.trim()] : [];
}
