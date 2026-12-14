import {
  mkdtemp,
  rename,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { withMockLink } from "./mock-link.ts";
import {
  resolveWorkspaceDependencies,
  Workspaces,
} from "../engine/workspaces.ts";
import { CommandError } from "../engine/npm.ts";
import { fakeNpm } from "./fixtures.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat), rename: vi.fn(fs.rename) };
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mui-unit-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("initializes isolated exact-version workspaces and inspects metadata without npm", async () => {
  const npm = vi.fn(fakeNpm());
  const workspaces = new Workspaces(root, npm);
  const five = await workspaces.init("five", "5");
  const latest = await workspaces.init("latest");
  expect(five).toMatchObject({
    schemaVersion: 1,
    name: "five",
    requestedMui: "5",
    resolvedMui: "5.10.0",
  });
  expect(latest).toMatchObject({
    requestedMui: "latest",
    resolvedMui: "7.3.0",
  });
  expect(latest.id).not.toBe(five.id);
  for (const workspace of [five, latest]) {
    const path = join(root, workspace.name);
    expect(await readdir(path)).toEqual([
      "node_modules",
      "package-lock.json",
      "package.json",
      "src",
      "theme.json",
      "workspace.json",
    ]);
    const manifest = JSON.parse(
      await readFile(join(path, "package.json"), "utf8"),
    );
    expect({ ...manifest.dependencies, ...manifest.devDependencies }).toEqual(
      workspace.dependencies,
    );
  }
  npm.mockClear();
  expect(await workspaces.inspect("five")).toEqual(five);
  expect(await workspaces.list()).toEqual([five, latest]);
  expect(npm).not.toHaveBeenCalled();
});

test("refuses duplicates without changing the committed workspace", async () => {
  const workspaces = new Workspaces(root, fakeNpm());
  const original = await workspaces.init("project", "5");
  await expect(workspaces.init("project", "7")).rejects.toMatchObject({
    code: "WORKSPACE_EXISTS",
  });
  expect(await workspaces.inspect("project")).toEqual(original);
});

test("coordinates competing initializers for the same name", async () => {
  const workspaces = new Workspaces(root, fakeNpm());
  const outcomes = await Promise.allSettled([
    workspaces.init("project", "5"),
    workspaces.init("project", "7"),
  ]);
  expect(outcomes.filter(({ status }) => status === "fulfilled")).toHaveLength(
    1,
  );
  expect(outcomes.find(({ status }) => status === "rejected")).toMatchObject({
    reason: { code: "WORKSPACE_EXISTS" },
  });
  expect(await readdir(root)).toEqual(["project"]);
});

test.each([
  "../outside",
  "/tmp/outside",
  "this/that",
  "a\\b",
  ".",
  "UPPER",
  "-option",
  "con",
])("rejects unsafe name %s", async (name) => {
  const npm = vi.fn(fakeNpm());
  await expect(new Workspaces(root, npm).init(name)).rejects.toMatchObject({
    code: "INVALID_NAME",
  });
  expect(await readdir(root)).toEqual([]);
  expect(npm).not.toHaveBeenCalled();
});

test("rejects symlink workspaces", async () => {
  await withMockLink(join(root, "linked"), async () => {
    const workspaces = new Workspaces(root, fakeNpm());
    await expect(workspaces.inspect("linked")).rejects.toMatchObject({
      code: "INVALID_WORKSPACE",
    });
    await expect(workspaces.init("linked")).rejects.toMatchObject({
      code: "WORKSPACE_EXISTS",
    });
  });
});

test("identifies the exact denied initialization rename without retrying", async () => {
  const destination = join(root, "blocked");
  const mock = vi.mocked(rename);
  const original = mock.getMockImplementation()!;
  mock.mockClear();
  await mock.withImplementation(
    async (from, to) => {
      if (to !== destination) return original(from, to);
      throw Object.assign(new Error("operation not permitted"), {
        code: "EPERM",
        syscall: "rename",
        path: from,
        dest: to,
      });
    },
    async () => {
      await expect(
        new Workspaces(root, fakeNpm()).init("blocked", "5"),
      ).rejects.toMatchObject({
        code: "EPERM",
        message: expect.stringContaining("publish staged workspace by rename"),
        detail: expect.stringMatching(/rename \[EPERM\].*project-.* -> /),
      });
    },
  );
  expect(mock.mock.calls.filter(([, to]) => to === destination)).toHaveLength(
    1,
  );
  expect(rename).toHaveBeenCalledWith(
    expect.stringContaining(join(root, ".init-blocked")),
    destination,
  );
  expect(await readdir(root)).toEqual([]);
});

test("cleans staging after an npm installation failure", async () => {
  const workspaces = new Workspaces(root, fakeNpm(true));
  await expect(workspaces.init("failed")).rejects.toMatchObject({
    code: "NPM_ERROR",
  });
  expect(await readdir(root)).toEqual([]);
  expect(await workspaces.list()).toEqual([]);
});

test("restores with npm ci alone and keeps the lockfile byte for byte", async () => {
  const npm = vi.fn(fakeNpm());
  const workspaces = new Workspaces(root, npm);
  await workspaces.init("project");
  const path = join(root, "project");
  const lock = join(path, "package-lock.json");
  const original = await readFile(lock);
  await rm(join(path, "node_modules"), { recursive: true });
  npm.mockClear();
  await workspaces.restore("project");
  expect(npm).toHaveBeenCalledExactlyOnceWith(
    expect.arrayContaining(["ci", "--strict-peer-deps"]),
    path,
  );
  expect(await readFile(lock)).toEqual(original);
  expect(await readdir(path)).toContain("node_modules");
});

test("resolve uses a disposable lockfile-only project", async () => {
  const npm = vi.fn(fakeNpm());
  expect(await resolveWorkspaceDependencies("5", npm)).toMatchObject({
    "@mui/material": "5.10.0",
  });
  const last = npm.mock.calls.at(-1);
  expect(last?.[0]).toContain("--package-lock-only");
  await expect(readdir(last![1]!)).rejects.toMatchObject({ code: "ENOENT" });
});

test("cleans reservations even when registry lookup fails", async () => {
  const workspaces = new Workspaces(root, async () => {
    throw new CommandError("REGISTRY_ERROR", "Registry unavailable.");
  });
  await expect(workspaces.init("failed")).rejects.toMatchObject({
    code: "REGISTRY_ERROR",
  });
  expect(await readdir(root)).toEqual([]);
});

test("refuses to restore a lockfile with changed pins", async () => {
  const npm = vi.fn(fakeNpm());
  const workspaces = new Workspaces(root, npm);
  await workspaces.init("project", "5");
  const lock = join(root, "project", "package-lock.json");
  const modified = (await readFile(lock, "utf8")).replace(
    '"node_modules/@mui/material":{"version":"5.10.0"}',
    '"node_modules/@mui/material":{"version":"7.3.0"}',
  );
  await writeFile(lock, modified);
  npm.mockClear();
  await expect(workspaces.restore("project")).rejects.toMatchObject({
    code: "INVALID_WORKSPACE",
  });
  expect(npm).not.toHaveBeenCalled();
  expect(await readFile(lock, "utf8")).toBe(modified);
});
