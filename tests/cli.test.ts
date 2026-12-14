import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const cli = fileURLToPath(new URL("../engine/cli.ts", import.meta.url));

test("help prints usage and exits successfully", () => {
  const result = spawnSync(process.execPath, [cli, "--help"], {
    encoding: "utf8",
  });

  expect(result.status).toBe(0);
  expect(result.stdout).toContain("Usage:");
  expect(result.stderr).toBe("");
});

test("list writes machine-readable JSON to stdout", () => {
  const result = spawnSync(process.execPath, [cli, "list"], {
    encoding: "utf8",
    env: {
      ...process.env,
      MUI_WORKSPACES_DIR: fileURLToPath(
        new URL("./nonexistent-workspaces", import.meta.url),
      ),
    },
  });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([]);
  expect(result.stderr).toBe("");
});

test.each([
  [["resolve", "--mui", "^7"], "INVALID_SELECTOR", 2],
  [["init", "../escape"], "INVALID_NAME", 2],
  [["wat"], "USAGE", 2],
  [["inspect", "missing"], "WORKSPACE_NOT_FOUND", 1],
] as const)("writes a structured error for %j", (args, code, status) => {
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      MUI_WORKSPACES_DIR: fileURLToPath(
        new URL("./nonexistent-workspaces", import.meta.url),
      ),
    },
  });
  expect(result.status).toBe(status);
  expect(result.stdout).toBe("");
  expect(JSON.parse(result.stderr)).toMatchObject({
    error: { code, message: expect.any(String) },
  });
});
