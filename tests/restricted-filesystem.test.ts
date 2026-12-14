import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("restricted filesystem preload denies promise and synchronous symlinks with EPERM", () => {
  const preload = fileURLToPath(
    new URL("./fixtures/deny-symlinks.cjs", import.meta.url),
  );
  const script = `
    import assert from "node:assert/strict";
    import { symlinkSync } from "node:fs";
    import { symlink } from "node:fs/promises";
    const expected = { code: "EPERM", syscall: "symlink", path: "source", dest: "target" };
    await assert.rejects(symlink("source", "target", "junction"), expected);
    assert.throws(() => symlinkSync("source", "target", "junction"), expected);
  `;
  const result = spawnSync(
    process.execPath,
    ["--require", preload, "--input-type=module", "-e", script],
    { encoding: "utf8" },
  );
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
});

test.skipIf(process.env.MUI_VERIFY_SYMLINK_DENIAL !== "1")(
  "the symlink-denial preload is active in the offline test worker",
  () => {
    expect(
      Reflect.get(globalThis, Symbol.for("mui.mockup.symlink-denial")),
    ).toBe(true);
  },
);
