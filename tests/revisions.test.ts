import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { withMockLink } from "./mock-link.ts";
import { hash } from "../engine/generation-manifest.ts";
import { parseMockup, type Mockup, type MockupNode } from "../engine/mockup.ts";
import { analyzeRevision } from "../engine/revision-diff.ts";
import {
  applyRevisionPatch,
  locateNodes,
  parseRevisionPatch,
  type RevisionOperation,
} from "../engine/revision-patch.ts";
import { readRevisionState, revisionMarker } from "../engine/revision-store.ts";
import { Workspaces } from "../engine/workspaces.ts";
import { fakeNpm, installComponentFixtures } from "./fixtures.ts";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, rename: vi.fn(real.rename), lstat: vi.fn(real.lstat) };
});
const realFs =
  await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

const node = (
  id: string,
  component = "Button",
  children?: MockupNode["children"],
): MockupNode => ({
  id,
  component,
  ...(children === undefined ? {} : { children }),
});
const screen = (id: string, root: MockupNode) => ({
  id,
  name: id,
  viewport: { width: 640, height: 480 },
  root,
});
const doc = (...screens: Mockup["screens"]): Mockup => ({
  schemaVersion: 1,
  id: "demo",
  name: "Demo",
  screens,
});
const base = "a".repeat(64);
const patch = (operations: RevisionOperation[], baseRevision = base) => ({
  schemaVersion: 1 as const,
  baseRevision,
  description: "Targeted design update",
  operations,
});
const validate = (operations: RevisionOperation[]) =>
  parseRevisionPatch(JSON.stringify(patch(operations)));

test("applies every supported operation in declared order with explicit placements", () => {
  const first = node("root", "Box", [
    {
      ...node("a", "Button", ["old"]),
      props: { sx: { color: "red", fontSize: 12 } },
      elements: { startIcon: node("icon", "icon:Add") },
    },
    node("b", "Box", [node("remove-me", "Button")]),
    node("move-me", "Button"),
  ]);
  const untouched = screen("unchanged", node("independent"));
  const input = doc(
    screen("first", first),
    screen("delete", node("another")),
    untouched,
  );
  const operations: RevisionOperation[] = [
    { op: "setProp", nodeId: "a", path: ["sx", "color"], value: "blue" },
    { op: "unsetProp", nodeId: "a", path: ["sx", "fontSize"] },
    {
      op: "insertNode",
      parentId: "b",
      position: { placement: "before", siblingId: "remove-me" },
      node: node("added"),
    },
    {
      op: "moveNode",
      nodeId: "move-me",
      parentId: "b",
      position: { placement: "after", siblingId: "added" },
    },
    { op: "removeNode", nodeId: "remove-me" },
    {
      op: "replaceNode",
      nodeId: "added",
      node: node("added", "Typography", ["legend"]),
    },
    { op: "setText", nodeId: "a", index: 0, text: "new" },
    {
      op: "setElement",
      nodeId: "a",
      property: "startIcon",
      node: node("icon", "icon:Edit"),
      replace: true,
    },
    { op: "unsetElement", nodeId: "a", property: "startIcon" },
    {
      op: "setElement",
      nodeId: "a",
      property: "endIcon",
      node: node("new-icon", "icon:Add"),
    },
    { op: "addScreen", screen: screen("added-screen", node("new-root")) },
    { op: "removeScreen", screenId: "delete" },
    {
      op: "updateScreen",
      screenId: "first",
      changes: { name: "First", viewport: { width: 700, height: 500 } },
    },
    { op: "updateDocument", changes: { name: "Updated" } },
  ];
  const before = structuredClone(input);
  const request = validate(operations);
  const result = applyRevisionPatch(input, request);
  expect(applyRevisionPatch(input, request)).toEqual(result);
  expect(input).toEqual(before);
  expect(result.candidate.name).toBe("Updated");
  expect(result.candidate.screens.map(({ id }) => id)).toEqual([
    "first",
    "unchanged",
    "added-screen",
  ]);
  expect(result.candidate.screens[1]).toEqual(untouched);
  expect(result.candidate.screens[0].viewport).toEqual({
    width: 700,
    height: 500,
  });
  const locations = locateNodes(result.candidate);
  expect(locations.get("b")?.node.children).toEqual([
    node("added", "Typography", ["legend"]),
    node("move-me"),
  ]);
  expect(locations.get("a")?.node).toMatchObject({
    props: { sx: { color: "blue" } },
    children: ["new"],
    elements: { endIcon: { id: "new-icon" } },
  });
  expect(result.operations.every(({ status }) => status === "changed")).toBe(
    true,
  );
  expect(analyzeRevision(input, result.candidate, result)).toMatchObject({
    affectedScreenIds: ["added-screen", "delete", "first"],
    unchangedScreenIds: ["unchanged"],
    movedNodeIds: ["move-me"],
    removedNodeIds: ["another", "icon", "remove-me"],
    addedNodeIds: ["added", "new-icon", "new-root"],
    directlyModifiedNodeIds: expect.arrayContaining(["move-me", "a"]),
    indirectlyAffectedNodeIds: expect.arrayContaining(["root"]),
  });
});

test("reports no-op operations and a cancelled patch without changing unaffected containers", () => {
  const initial = doc(screen("first", node("root", "Button", ["Hello"])));
  const result = applyRevisionPatch(
    initial,
    validate([
      { op: "setText", nodeId: "root", index: 0, text: "Hello" },
      { op: "setProp", nodeId: "root", path: ["disabled"], value: true },
      { op: "unsetProp", nodeId: "root", path: ["disabled"] },
    ]),
  );
  expect(result.operations.map(({ status }) => status)).toEqual([
    "no-op",
    "changed",
    "changed",
  ]);
  expect(result.candidate).toEqual(initial);
  expect(analyzeRevision(initial, result.candidate, result).changed).toBe(
    false,
  );
});

test("supports same-parent relative movement and flags actual order changes without marking shifted siblings", () => {
  const initial = doc(
    screen(
      "first",
      node("root", "Box", [node("a"), "spacer", node("b"), node("c")]),
    ),
  );
  const result = applyRevisionPatch(
    initial,
    validate([
      {
        op: "moveNode",
        nodeId: "c",
        parentId: "root",
        position: { placement: "first" },
      },
      {
        op: "moveNode",
        nodeId: "a",
        parentId: "root",
        position: { placement: "last" },
      },
    ]),
  );
  expect(result.candidate.screens[0].root.children).toEqual([
    node("c"),
    "spacer",
    node("b"),
    node("a"),
  ]);
  expect(
    analyzeRevision(initial, result.candidate, result).movedNodeIds,
  ).toEqual(["a", "c"]);
});

test.each([
  [{ op: "setProp", nodeId: "a", path: ["constructor"], value: 1 }],
  [{ op: "setProp", nodeId: "a", path: ["sx", "__proto__"], value: {} }],
  [{ op: "setProp", nodeId: "a", path: ["bad.path"], value: 1 }],
  [{ op: "setProp", nodeId: "a", path: ["x"], value: 1, file: "/tmp/no" }],
  [{ op: "execute", command: "anything" }],
  [
    {
      op: "insertNode",
      parentId: "a",
      position: { placement: "first", siblingId: "b" },
      node: node("c"),
    },
  ],
  [{ op: "replaceNode", nodeId: "../a", node: node("a") }],
])(
  "rejects unsafe, unknown, or ambiguous patch schema fields %#",
  (operation) => {
    expect(() =>
      parseRevisionPatch(
        JSON.stringify({ ...patch([]), operations: [operation] }),
      ),
    ).toThrowError(expect.objectContaining({ code: "REVISION_PATCH" }));
  },
);

test("rejects oversized patches, excessive operation counts, and unsafe object keys", () => {
  expect(() => parseRevisionPatch(" ".repeat(256 * 1024 + 1))).toThrowError(
    expect.objectContaining({ code: "REVISION_PATCH" }),
  );
  const op = { op: "setText", nodeId: "root", index: 0, text: "new" } as const;
  expect(() => validate(Array.from({ length: 101 }, () => op))).toThrowError(
    expect.objectContaining({ code: "REVISION_PATCH" }),
  );
  const raw = JSON.stringify(
    patch([{ op: "setProp", nodeId: "root", path: ["sx"], value: "bad" }]),
  ).replace('"bad"', '{"__proto__":{"polluted":true}}');
  expect(() => parseRevisionPatch(raw)).toThrowError(
    expect.objectContaining({
      diagnostics: [
        expect.objectContaining({ path: "/operations/0/value/__proto__" }),
      ],
    }),
  );
});

test.each<RevisionOperation[]>([
  [{ op: "removeNode", nodeId: "root" }],
  [{ op: "removeNode", nodeId: "missing" }],
  [{ op: "removeNode", nodeId: "icon" }],
  [
    {
      op: "moveNode",
      nodeId: "a",
      parentId: "descendant",
      position: { placement: "first" },
    },
  ],
  [
    {
      op: "moveNode",
      nodeId: "icon",
      parentId: "root",
      position: { placement: "first" },
    },
  ],
  [
    {
      op: "insertNode",
      parentId: "root",
      position: { placement: "before", siblingId: "descendant" },
      node: node("added"),
    },
  ],
  [
    {
      op: "insertNode",
      parentId: "root",
      position: { placement: "last" },
      node: node("a"),
    },
  ],
  [{ op: "replaceNode", nodeId: "a", node: node("renamed") }],
  [{ op: "setProp", nodeId: "a", path: ["list", "0"], value: true }],
  [{ op: "setProp", nodeId: "a", path: ["missing", "value"], value: true }],
  [{ op: "setText", nodeId: "root", index: 0, text: "not a child string" }],
  [
    {
      op: "setElement",
      nodeId: "a",
      property: "startIcon",
      node: node("icon", "icon:Add"),
    },
  ],
  [{ op: "addScreen", screen: screen("first", node("new-root")) }],
])(
  "rejects structurally unsafe operations %# and keeps the input",
  (operation) => {
    const initial = doc(
      screen(
        "first",
        node("root", "Box", [
          {
            ...node("a", "Box", [node("descendant")]),
            props: { list: [1] },
            elements: { startIcon: node("icon", "icon:Add") },
          },
        ]),
      ),
    );
    const before = structuredClone(initial);
    expect(() =>
      applyRevisionPatch(initial, validate([operation])),
    ).toThrowError(
      expect.objectContaining({
        code: "REVISION_OPERATION",
        diagnostics: [expect.objectContaining({ operationIndex: 0 })],
      }),
    );
    expect(initial).toEqual(before);
  },
);

test("permits a temporarily invalid intermediate tree and preserves exact negative zero values", () => {
  const initial = doc(
    screen("only", { ...node("root", "Button"), props: { tabIndex: -0 } }),
  );
  const changed = applyRevisionPatch(
    initial,
    validate([
      { op: "removeScreen", screenId: "only" },
      { op: "addScreen", screen: screen("next", node("new-root")) },
    ]),
  );
  expect(changed.candidate.screens[0].id).toBe("next");
  const candidate = applyRevisionPatch(
    initial,
    validate([{ op: "setProp", nodeId: "root", path: ["tabIndex"], value: 0 }]),
  );
  expect(analyzeRevision(initial, candidate.candidate).modifiedNodeIds).toEqual(
    ["root"],
  );
});

let root: string;
let project: string;
let workspaces: Workspaces;
let initialFile: string;
const initialDoc = doc(
  screen("first", {
    ...node("action", "Button", ["Save", node("sibling", "Button")]),
    elements: { startIcon: node("plus", "icon:Add") },
  }),
  screen("second", node("next", "Button", ["Untouched"])),
);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "revision-unit-"));
  project = join(root, "demo");
  workspaces = new Workspaces(root, fakeNpm());
  initialFile = join(root, "initial.json");
  vi.mocked(rename).mockImplementation(realFs.rename);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function fixture(legacy = false) {
  const workspace = await workspaces.init("demo");
  await installComponentFixtures(project, workspace.dependencies);
  const original = JSON.stringify(initialDoc, null, 4) + "\n";
  await writeFile(initialFile, original);
  if (legacy) {
    await mkdir(join(project, "spec"));
    await writeFile(join(project, "spec", "mockup.json"), original);
  } else await workspaces.spec("demo", { action: "create", file: initialFile });
  return readRevisionState(project);
}

async function proposal(
  baseRevision: string,
  operations: RevisionOperation[],
  fileName = "patch.json",
) {
  const file = join(root, fileName);
  await writeFile(
    file,
    JSON.stringify(patch(operations, baseRevision), null, 2) + "\n",
  );
  return file;
}
async function snapshot() {
  const files = [
    "spec/mockup.json",
    "revisions/head.json",
    "theme.json",
    "package.json",
    "package-lock.json",
    "workspace.json",
  ];
  return {
    files: await Promise.all(
      files.map((file) => readFile(join(project, file))),
    ),
    revisions: (await readdir(join(project, "revisions"))).sort(),
    root: (await readdir(project)).sort(),
  };
}

test("creates and inspects initial snapshots and validates preview without persistent changes", async () => {
  const { record } = await fixture();
  expect(record).toMatchObject({
    sequence: 1,
    kind: "initial",
    parentId: null,
  });
  expect(
    await readFile(join(project, "revisions", record!.id, "mockup.json")),
  ).toEqual(await readFile(initialFile));
  const outline = await workspaces.spec("demo", { action: "outline" });
  expect(outline).toMatchObject({
    revisionId: record!.id,
    nodes: expect.arrayContaining([
      {
        id: "plus",
        component: "icon:Add",
        screenId: "first",
        parentId: "action",
        path: "/screens/0/root/elements/startIcon",
        placement: "element",
        elementProperty: "startIcon",
      },
    ]),
  });
  expect(
    await workspaces.spec("demo", { action: "inspect", node: "sibling" }),
  ).toMatchObject({
    node: { id: "sibling" },
    location: { placement: "child", childIndex: 1, parentId: "action" },
  });
  expect(
    await workspaces.spec("demo", { action: "inspect", screen: "second" }),
  ).toMatchObject({ screen: initialDoc.screens[1] });
  const file = await proposal(record!.id, [
    { op: "setText", nodeId: "action", index: 0, text: "Update" },
    { op: "setProp", nodeId: "action", path: ["variant"], value: "outlined" },
  ]);
  const before = await snapshot();
  const preview = await workspaces.revision("demo", {
    action: "preview",
    file,
  });
  expect(preview).toMatchObject({
    status: "preview",
    changes: { affectedScreenIds: ["first"], unchangedScreenIds: ["second"] },
  });
  expect(preview).not.toHaveProperty("candidate");
  expect(await snapshot()).toEqual(before);
  await workspaces.revision("demo", { action: "apply", file });
  const head = (await readRevisionState(project)).record!;
  expect(head.parentId).toBe(record!.id);
  expect(
    (await readRevisionState(project)).accepted?.document.screens[1],
  ).toEqual(initialDoc.screens[1]);
  expect(
    await workspaces.revision("demo", { action: "inspect", id: head.id }),
  ).toMatchObject({
    revision: { patchHash: hash(await readFile(file)) },
    patch: { baseRevision: record!.id },
  });
  expect(
    await workspaces.revision("demo", {
      action: "diff",
      from: record!.id,
      to: head.id,
    }),
  ).toMatchObject({ changes: { modifiedNodeIds: ["action"] } });
  expect((await snapshot()).files.slice(2)).toEqual(before.files.slice(2));
});

test("invalid final validation, stale bases, and no-op patches preserve history and the accepted document", async () => {
  const { record } = await fixture();
  const before = await snapshot();
  const invalid = await proposal(record!.id, [
    {
      op: "setProp",
      nodeId: "action",
      path: ["variant"],
      value: "unsupported",
    },
  ]);
  await expect(
    workspaces.revision("demo", { action: "apply", file: invalid }),
  ).rejects.toMatchObject({
    code: "SPEC_TYPE",
    diagnostics: expect.arrayContaining([
      expect.objectContaining({ nodeId: "action", operationIndexes: [0] }),
    ]),
  });
  const noChange = await proposal(record!.id, [
    { op: "setText", nodeId: "action", index: 0, text: "Save" },
  ]);
  expect(
    await workspaces.revision("demo", { action: "apply", file: noChange }),
  ).toMatchObject({ status: "no-change", revisionId: record!.id });
  const stale = await proposal(base, [
    { op: "setText", nodeId: "action", index: 0, text: "Other" },
  ]);
  await expect(
    workspaces.revision("demo", { action: "apply", file: stale }),
  ).rejects.toMatchObject({
    code: "REVISION_STALE",
    detail: expect.stringContaining(record!.id),
  });
  expect(await snapshot()).toEqual(before);
});

test("adopts a legacy specification explicitly and retains its exact accepted bytes", async () => {
  expect((await fixture(true)).record).toBeUndefined();
  expect(await workspaces.spec("demo", { action: "outline" })).toMatchObject({
    revisionId: null,
  });
  expect(
    await workspaces.revision("demo", { action: "history" }),
  ).toMatchObject({ status: "uninitialized", revisions: [] });
  expect(await readdir(project)).not.toContain("revisions");
  const original = await readFile(initialFile);
  const status = await workspaces.revision("demo", { action: "init" });
  expect(status).toMatchObject({ status: "initialized" });
  expect(await readFile(join(project, "spec", "mockup.json"))).toEqual(
    original,
  );
  expect(await workspaces.revision("demo", { action: "init" })).toMatchObject({
    status: "already-initialized",
  });
});

test("restores snapshots as new revisions, including undo, while leaving archived revisions intact", async () => {
  const { record } = await fixture();
  const draft = await proposal(record!.id, [
    { op: "setText", nodeId: "action", index: 0, text: "Changed" },
  ]);
  await workspaces.revision("demo", { action: "apply", file: draft });
  const second = (await readRevisionState(project)).record!;
  const backup = await readFile(
    join(project, "revisions", second.id, "mockup.json"),
  );
  await workspaces.revision("demo", { action: "restore", id: record!.id });
  const restored = (await readRevisionState(project)).record!;
  expect(restored).toMatchObject({
    kind: "restore",
    sequence: 3,
    parentId: second.id,
    restoredFrom: record!.id,
    specificationHash: record!.specificationHash,
  });
  expect(restored.id).not.toBe(record!.id);
  expect(
    await readFile(join(project, "revisions", second.id, "mockup.json")),
  ).toEqual(backup);
  await workspaces.revision("demo", { action: "undo" });
  expect((await readRevisionState(project)).record).toMatchObject({
    sequence: 4,
    restoredFrom: second.id,
  });
});

test("detects external accepted modifications, altered snapshots, and unsafe history paths", async () => {
  const { record } = await fixture();
  const spec = join(project, "spec", "mockup.json");
  const original = await readFile(spec, "utf8");
  await writeFile(spec, original + "\n");
  await expect(
    workspaces.spec("demo", { action: "outline" }),
  ).rejects.toMatchObject({ code: "REVISION_DIVERGED" });
  await expect(
    workspaces.revision("demo", { action: "init" }),
  ).rejects.toMatchObject({ code: "REVISION_DIVERGED" });
  await writeFile(spec, original);
  const archived = join(project, "revisions", record!.id, "mockup.json");
  await writeFile(archived, original + "\n");
  await expect(
    workspaces.revision("demo", { action: "history" }),
  ).rejects.toMatchObject({ code: "REVISION_HISTORY" });
  await withMockLink(archived, async () => {
    await expect(
      workspaces.revision("demo", { action: "restore", id: record!.id }),
    ).rejects.toMatchObject({ code: "INVALID_WORKSPACE" });
  });
});

test("competing patches from the same base publish a single successor", async () => {
  const { record } = await fixture();
  const file = await proposal(record!.id, [
    { op: "setText", nodeId: "action", index: 0, text: "Changed" },
  ]);
  const outcomes = await Promise.allSettled([
    workspaces.revision("demo", { action: "apply", file }),
    workspaces.revision("demo", { action: "apply", file }),
  ]);
  expect(outcomes.filter(({ status }) => status === "fulfilled")).toHaveLength(
    1,
  );
  expect(outcomes.find(({ status }) => status === "rejected")).toMatchObject({
    reason: { code: expect.stringMatching(/^REVISION_(PENDING|STALE)$/) },
  });
  expect((await readRevisionState(project)).record?.sequence).toBe(2);
});

test("publication failure after the specification swap restores prior bytes and history", async () => {
  const { record } = await fixture();
  const file = await proposal(record!.id, [
    { op: "setText", nodeId: "action", index: 0, text: "Changed" },
  ]);
  const before = await snapshot();
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (from === join(project, revisionMarker, "next-head.json"))
      throw new Error("Mock head publication failure");
    await realFs.rename(from, to);
  });
  await expect(
    workspaces.revision("demo", { action: "apply", file }),
  ).rejects.toThrow("Mock head publication failure");
  expect(await snapshot()).toEqual(before);
});

test.each([false, true])(
  "recovers a terminated writer with committed head %s",
  async (committed) => {
    const { record } = await fixture();
    const file = await proposal(record!.id, [
      { op: "setText", nodeId: "action", index: 0, text: "Changed" },
    ]);
    const previousHead = await readFile(
      join(project, "revisions", "head.json"),
    );
    await workspaces.revision("demo", { action: "apply", file });
    const next = (await readRevisionState(project)).record!;
    const stage = join(project, revisionMarker);
    await mkdir(stage);
    await writeFile(join(stage, "owner.json"), '{"pid":2147483647}');
    await writeFile(
      join(stage, "journal.json"),
      JSON.stringify({
        schemaVersion: 1,
        previousHead: record!.id,
        nextHead: next.id,
        previousSpec: record!.specificationHash,
        nextSpec: next.specificationHash,
      }),
    );
    await writeFile(
      join(stage, "previous-spec.json"),
      await readFile(initialFile),
    );
    if (!committed)
      await writeFile(join(project, "revisions", "head.json"), previousHead);
    await expect(
      workspaces.spec("demo", { action: "inspect" }),
    ).rejects.toMatchObject({ code: "REVISION_PENDING" });
    expect(
      await workspaces.revision("demo", { action: "recover" }),
    ).toMatchObject({
      status: committed ? "committed" : "rolled-back",
      revisionId: committed ? next.id : record!.id,
    });
    expect((await readRevisionState(project)).record?.id).toBe(
      committed ? next.id : record!.id,
    );
    expect(await readdir(project)).not.toContain(revisionMarker);
  },
);

test("CLI reports targeted context and rejected revision arguments as JSON", async () => {
  const { record } = await fixture();
  const cli = fileURLToPath(new URL("../engine/cli.ts", import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      env: { ...process.env, MUI_WORKSPACES_DIR: root },
    });
  const inspected = run("spec", "inspect", "demo", "--node", "plus");
  expect(inspected.status, inspected.stderr).toBe(0);
  expect(JSON.parse(inspected.stdout)).toMatchObject({
    revisionId: record!.id,
    location: { elementProperty: "startIcon" },
  });
  const invalid = run(
    "revision",
    "inspect",
    "demo",
    "--revision",
    "../outside",
  );
  expect(invalid.status).toBe(1);
  expect(JSON.parse(invalid.stderr)).toMatchObject({
    error: { code: "REVISION_ID" },
  });
}, 15_000);

test("rejects a manually rewound head that would branch an existing linear history", async () => {
  const { record } = await fixture();
  const file = await proposal(record!.id, [
    { op: "setText", nodeId: "action", index: 0, text: "Changed" },
  ]);
  await workspaces.revision("demo", { action: "apply", file });
  await writeFile(
    join(project, "revisions", "head.json"),
    JSON.stringify({ schemaVersion: 1, revisionId: record!.id }),
  );
  await writeFile(
    join(project, "spec", "mockup.json"),
    await readFile(initialFile),
  );
  await expect(
    workspaces.revision("demo", { action: "apply", file }),
  ).rejects.toMatchObject({ code: "REVISION_HISTORY" });
});

test("explicitly replaces a screen root or element while preserving the targeted identity", () => {
  const original = doc(
    screen("main", {
      ...node("root", "Button"),
      elements: { startIcon: node("icon", "icon:Add") },
    }),
  );
  const result = applyRevisionPatch(
    original,
    validate([
      { op: "replaceNode", nodeId: "icon", node: node("icon", "icon:Edit") },
      {
        op: "replaceNode",
        nodeId: "root",
        node: {
          ...node("root", "IconButton"),
          elements: { loadingIndicator: node("icon", "icon:Edit") },
        },
      },
    ]),
  );
  expect(result.candidate.screens[0].root).toMatchObject({
    id: "root",
    component: "IconButton",
    elements: { loadingIndicator: { id: "icon", component: "icon:Edit" } },
  });
  expect(analyzeRevision(original, result.candidate, result)).toMatchObject({
    movedNodeIds: ["icon"],
    replacedNodeIds: ["icon", "root"],
  });
});

test("changed theme inputs are detected before revision publication", async () => {
  const { record } = await fixture();
  const file = await proposal(record!.id, [
    { op: "setText", nodeId: "action", index: 0, text: "Changed" },
  ]);
  const before = await snapshot();
  const theme = join(project, "theme.json");
  vi.mocked(rename).mockImplementation(async (from, to) => {
    await realFs.rename(from, to);
    if (to === join(project, revisionMarker, "journal.json")) {
      await writeFile(theme, '{"palette":{"mode":"dark"}}\n');
    }
  });
  await expect(
    workspaces.revision("demo", { action: "apply", file }),
  ).rejects.toMatchObject({ code: "REVISION_CHANGED" });
  expect((await snapshot()).files.slice(0, 2)).toEqual(
    before.files.slice(0, 2),
  );
  expect((await snapshot()).revisions).toEqual(before.revisions);
  expect(await readFile(theme, "utf8")).toBe('{"palette":{"mode":"dark"}}\n');
});
