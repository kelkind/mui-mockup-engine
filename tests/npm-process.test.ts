import { execFile } from "node:child_process";
import { expect, test, vi } from "vitest";
import { runNpm } from "../engine/npm.ts";

vi.mock("node:child_process", () => ({
  execFile: vi.fn((_file, _args, _options, callback) => {
    const error = Object.assign(new Error("Command failed"), {
      killed: true,
      signal: "SIGTERM",
      code: null,
      stderr: "npm warn deprecated fixture",
    });
    callback(error);
  }),
}));

test("reports a killed npm install as a timeout even if stderr contains a warning", async () => {
  await expect(runNpm(["install"], process.cwd())).rejects.toMatchObject({
    code: "NPM_TIMEOUT",
    message: `npm install timed out after ${process.platform === "win32" ? 360 : 180} seconds.`,
    detail: expect.stringContaining("npm warn deprecated fixture"),
  });
  expect(execFile).toHaveBeenCalledOnce();
});
