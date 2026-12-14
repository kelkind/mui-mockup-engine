import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describeFailure } from "./system-errors.ts";
import { CommandError } from "./npm.ts";
import {
  assertCompilerSources,
  installedPackage,
  workspaceCompiler,
} from "./workspace-types.ts";
import { themeJson, themeSource, type ThemeConfig } from "./theme-config.ts";

const styles = "@mui/material/styles";

const worker = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts") ? "./theme-worker.ts" : "./theme-worker.js",
    import.meta.url,
  ),
);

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
      describeFailure(error, "verify installed MUI", workspace),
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

  const result = spawnSync(process.execPath, [worker, workspace, mui], {
    cwd: workspace,
    input: themeJson(config),
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    timeout: 15_000,
    env: { ...process.env, NODE_OPTIONS: "", NODE_PATH: "" },
  });
  if (result.status !== 0) {
    const failedConstruction = result.status === 3;
    throw new CommandError(
      failedConstruction ? "THEME_RUNTIME" : "THEME_ENVIRONMENT",
      failedConstruction
        ? "Native MUI createTheme rejected the configuration."
        : "Unable to execute native MUI createTheme. Check workspace dependencies.",
      result.error
        ? describeFailure(result.error, "spawn theme worker", worker) +
            ` (working directory: ${workspace})`
        : result.stderr?.trim() ||
            `Theme worker at ${worker} exited with ${result.signal ?? result.status} (working directory: ${workspace}).`,
    );
  }
  return result.stderr.trim() ? [result.stderr.trim()] : [];
}
