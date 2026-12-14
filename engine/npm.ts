import { execFile } from "node:child_process";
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

export const runNpm: RunNpm = async (args, cwd) => {
  try {
    const { stdout } = await execute("npm", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 180_000,
    });
    return stdout.trim();
  } catch (error) {
    const failure = error as { stderr?: string; message: string };
    const detail = failure.stderr?.trim() || failure.message;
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
