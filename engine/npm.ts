import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

export class CommandError extends Error {
  readonly code: string;
  readonly detail?: string;

  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

export type RunNpm = (args: string[], cwd?: string) => Promise<string>;

const execute = promisify(execFile);

export async function findWindowsNpmCli(
  nodeExecutable: string,
  npmExecPath?: string,
): Promise<string> {
  const bundledCli = (executable: string) =>
    join(dirname(executable), "node_modules", "npm", "bin", "npm-cli.js");
  const candidates = new Set([bundledCli(nodeExecutable)]);
  const resolvedNode = await realpath(nodeExecutable).catch(() => undefined);
  if (resolvedNode) candidates.add(bundledCli(resolvedNode));
  if (
    npmExecPath &&
    isAbsolute(npmExecPath) &&
    basename(npmExecPath).toLowerCase() === "npm-cli.js"
  ) {
    candidates.add(npmExecPath);
  }
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    }
  }
  throw new CommandError(
    "NPM_NOT_FOUND",
    "Could not locate npm-cli.js for this Windows Node installation.",
    "Install Node.js with npm, or launch the engine from an npm installation that supplies its npm_execpath.",
  );
}

export const runNpm: RunNpm = async (args, cwd) => {
  const windows = process.platform === "win32";
  const commandName = args[0];
  const timeout =
    windows && (commandName === "install" || commandName === "ci")
      ? 360_000
      : 180_000;
  try {
    const command = windows ? process.execPath : "npm";
    const commandArgs = windows
      ? [
          await findWindowsNpmCli(process.execPath, process.env.npm_execpath),
          ...args,
        ]
      : args;
    const { stdout } = await execute(command, commandArgs, {
      cwd,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout,
    });
    return stdout.trim();
  } catch (error) {
    if (error instanceof CommandError) throw error;
    const failure = error as NodeJS.ErrnoException & {
      stderr?: string;
      killed?: boolean;
      signal?: string;
    };
    const stderr = failure.stderr?.trim();
    if (failure.killed && failure.signal === "SIGTERM" && !failure.code) {
      throw new CommandError(
        "NPM_TIMEOUT",
        `npm ${commandName} timed out after ${timeout / 1000} seconds.`,
        [`Working directory: ${cwd ?? process.cwd()}`, stderr]
          .filter(Boolean)
          .join("\n"),
      );
    }
    const detail = stderr || failure.message;
    const code = /\bERESOLVE\b/.test(detail)
      ? "DEPENDENCY_CONFLICT"
      : args[0] === "view"
        ? "REGISTRY_ERROR"
        : "NPM_ERROR";
    throw new CommandError(code, `npm ${args[0]} failed`, detail);
  }
};

export const installFlags = [
  "--workspaces=false",
  "--global=false",
  "--strict-peer-deps",
  "--engine-strict",
  "--ignore-scripts",
  "--include=dev",
  "--include=peer",
  "--include=optional",
  "--include=prod",
  "--no-audit",
  "--no-fund",
  "--no-force",
  "--no-legacy-peer-deps",
];

export function npmJson(output: string, context: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    throw new CommandError(
      "REGISTRY_ERROR",
      `Invalid npm metadata for ${context}`,
    );
  }
}
