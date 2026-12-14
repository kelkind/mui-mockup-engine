import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { CommandError } from "./npm.ts";
import {
  parseTheme,
  themeJson,
  themeSource,
  type ThemeConfig,
} from "./theme-config.ts";
import { validateInstalledTheme } from "./theme-validation.ts";

async function existing(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function regularText(path: string): Promise<string | undefined> {
  const info = await existing(path);
  if (!info) return undefined;
  if (!info.isFile()) {
    throw new CommandError(
      "THEME_ENVIRONMENT",
      `Expected a regular theme file at ${path}.`,
    );
  }
  return readFile(path, "utf8");
}

export async function readThemeCandidate(path: string): Promise<ThemeConfig> {
  try {
    if (!(await stat(path)).isFile())
      throw new Error("Expected a regular input file.");
    return parseTheme(await readFile(path, "utf8"));
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError(
      "THEME_ENVIRONMENT",
      `Cannot read theme candidate ${path}.`,
      String(error),
    );
  }
}

type ThemeOperation =
  | { action: "inspect" | "reset" | "generate" }
  | { action: "validate" | "apply"; file: string };

export async function manageTheme(
  workspace: string,
  version: string,
  operation: ThemeOperation,
) {
  const src = join(workspace, "src");
  const configPath = join(workspace, "theme.json");
  const sourcePath = join(src, "theme.ts");
  const stage = join(workspace, ".theme-write");

  async function readSource() {
    const dir = await existing(src);
    if (dir && !dir.isDirectory()) {
      throw new CommandError(
        "THEME_ENVIRONMENT",
        "Workspace src must be a real directory.",
      );
    }
    return regularText(sourcePath);
  }

  const { action } = operation;
  if (action === "inspect") {
    const pending = Boolean(await existing(stage));
    const config = await regularText(configPath);
    const source = await readSource();
    const theme = config === undefined ? null : parseTheme(config);
    const status =
      pending || (await existing(stage))
        ? "pending"
        : theme === null && source === undefined
          ? "uninitialized"
          : theme !== null && source === themeSource(theme)
            ? "current"
            : "stale";
    return { muiVersion: version, status, theme };
  }
  if (action === "validate") {
    const theme = await readThemeCandidate(operation.file);
    const warnings = await validateInstalledTheme(workspace, version, theme);
    return { muiVersion: version, status: "valid", theme, warnings };
  }

  try {
    await mkdir(stage);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new CommandError(
        "THEME_BUSY",
        "A theme write is active or interrupted. See the theme recovery instructions.",
      );
    }
    throw error;
  }

  let preserveStage = false;
  try {
    if (await existing(join(workspace, ".revision-write")))
      throw new CommandError(
        "THEME_BUSY",
        "Finish the pending specification revision before writing the theme.",
      );
    const previousSource = await readSource();
    const current = await regularText(configPath);
    let theme: ThemeConfig;
    if (action === "generate") {
      if (current === undefined) {
        throw new CommandError(
          "THEME_MISSING",
          "Workspace has no theme.json. Use theme reset or theme apply to initialize it.",
        );
      }
      theme = parseTheme(current);
    } else {
      theme =
        action === "apply" ? await readThemeCandidate(operation.file) : {};
    }
    const warnings = await validateInstalledTheme(workspace, version, theme);

    const stagedSource = join(stage, "theme.ts");
    const stagedConfig = join(stage, "theme.json");
    await writeFile(stagedSource, themeSource(theme), { flag: "wx" });
    if (action !== "generate") {
      await writeFile(stagedConfig, themeJson(theme), { flag: "wx" });
      if (previousSource !== undefined) {
        await writeFile(join(stage, "previous.ts"), previousSource, {
          flag: "wx",
        });
      }
    }
    await mkdir(src, { recursive: true });
    await rename(stagedSource, sourcePath);
    if (action !== "generate") {
      try {
        // The authoritative configuration is the commit point.
        await rename(stagedConfig, configPath);
      } catch (error) {
        try {
          if (previousSource === undefined) await rm(sourcePath);
          else await rename(join(stage, "previous.ts"), sourcePath);
        } catch (rollback) {
          preserveStage = true;
          throw new CommandError(
            "THEME_ENVIRONMENT",
            "Theme commit and source rollback failed. See the theme recovery instructions.",
            `${error}\n${rollback}`,
          );
        }
        throw error;
      }
    }
    return { muiVersion: version, status: "current", theme, warnings };
  } finally {
    if (!preserveStage) await rm(stage, { recursive: true, force: true });
  }
}
