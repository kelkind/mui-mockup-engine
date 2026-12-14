import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { format } from "prettier";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { GeneratedScreen } from "../engine/generation-manifest.ts";
import { interactivePreviewEntry } from "../engine/interactive-preview.ts";
import {
  initialScreenState,
  stateValueMatches,
} from "../engine/interactions.ts";
import {
  parseMockup,
  validateRegistry,
  type Mockup,
  type MockupNode,
} from "../engine/mockup.ts";
import { validateMockupTypes } from "../engine/mockup-types.ts";
import { parseRenderManifest, renderPaths } from "../engine/render-manifest.ts";
import { manageRendering } from "../engine/rendering.ts";
import { analyzeRevision } from "../engine/revision-diff.ts";
import {
  applyRevisionPatch,
  parseRevisionPatch,
  type RevisionOperation,
} from "../engine/revision-patch.ts";
import { readRevisionState } from "../engine/revision-store.ts";
import { emitScreens, mapScreenSource } from "../engine/screen-source.ts";
import { Workspaces } from "../engine/workspaces.ts";
import { fakeNpm, installComponentFixtures } from "./fixtures.ts";

const fixture = fileURLToPath(
  new URL("./fixtures/prototypes/invitations.json", import.meta.url),
);
const base = "0".repeat(64);
const schemaPatch = (operations: RevisionOperation[], baseRevision = base) =>
  parseRevisionPatch(
    JSON.stringify({
      schemaVersion: 1,
      description: "Update interaction behavior",
      baseRevision,
      operations,
    }),
  );
const parse = (doc: Mockup) => parseMockup(JSON.stringify(doc));

function example(): Mockup {
  return {
    schemaVersion: 2,
    id: "sample",
    name: "Sample",
    screens: [
      {
        id: "main",
        name: "Main",
        viewport: { width: 640, height: 480 },
        state: [{ id: "is-disabled", type: "boolean", initial: false }],
        scenarios: [
          {
            id: "disabled",
            name: "Disabled",
            overrides: { "is-disabled": true },
          },
          { id: "baseline", name: "Baseline", overrides: {} },
        ],
        root: {
          id: "action",
          component: "Button",
          bindings: { disabled: { state: "is-disabled" } },
          events: {
            onClick: [{ action: "toggleState", target: "is-disabled" }],
          },
          children: ["Toggle"],
        },
      },
      {
        id: "other",
        name: "Other",
        viewport: { width: 640, height: 480 },
        root: { id: "other-button", component: "Button" },
      },
    ],
  };
}

test("keeps v1 strict and static and validates an authored v2 prototype", async () => {
  const staticDoc = example();
  staticDoc.schemaVersion = 1;
  expect(() => parse(staticDoc)).toThrowError(
    expect.objectContaining({ code: "SPEC_STRUCTURE" }),
  );
  const migrated = parseMockup(await readFile(fixture, "utf8"));
  expect(migrated.schemaVersion).toBe(2);
  expect(validateRegistry(migrated)).toEqual([]);
  expect(
    emitScreens({ ...staticDoc, screens: [staticDoc.screens[1]] })[0].source,
  ).not.toMatch(/useState|onNavigate|initialState/);
  expect(() => parseMockup('{"schemaVersion":17}')).toThrowError(
    expect.objectContaining({
      diagnostics: [expect.objectContaining({ path: "/schemaVersion" })],
    }),
  );
});

test("checks finite values, nullable scalars and homogeneous arrays", () => {
  expect(stateValueMatches("number", Infinity)).toBe(false);
  expect(stateValueMatches("number[]", [1, 2])).toBe(true);
  expect(stateValueMatches("number[]", [1, "bad"])).toBe(false);
  expect(stateValueMatches("nullable-boolean", null)).toBe(true);
  expect(stateValueMatches("string", null)).toBe(false);
});

test.each<[string, (doc: Mockup, node: MockupNode) => void, string]>([
  [
    "duplicate state",
    (doc) => {
      doc.screens[0].state!.push({ ...doc.screens[0].state![0] });
    },
    "/state/1/id",
  ],
  [
    "invalid initial value",
    (doc) => {
      doc.screens[0].state![0].initial = "false";
    },
    "/state/0/initial",
  ],
  [
    "duplicate scenario",
    (doc) => {
      doc.screens[0].scenarios!.push({ ...doc.screens[0].scenarios![0] });
    },
    "/scenarios/2/id",
  ],
  [
    "wrong override",
    (doc) => {
      doc.screens[0].scenarios![0].overrides["is-disabled"] = "true";
    },
    "/scenarios/0/overrides/is-disabled",
  ],
  [
    "missing override state",
    (doc) => {
      doc.screens[0].scenarios![0].overrides.missing = true;
    },
    "/scenarios/0/overrides/missing",
  ],
  [
    "missing binding target",
    (_, node) => {
      node.bindings!.disabled.state = "missing";
    },
    "/bindings/disabled/state",
  ],
  [
    "binding conflict",
    (_, node) => {
      node.props = { disabled: false };
    },
    "/bindings/disabled",
  ],
  [
    "wrong binding type",
    (doc) => {
      doc.screens[0].state![0] = {
        id: "is-disabled",
        type: "number",
        initial: 0,
      };
    },
    "/bindings/disabled/state",
  ],
  [
    "unsupported binding",
    (_, node) => {
      node.bindings = { href: { state: "is-disabled" } };
    },
    "/bindings/href",
  ],
  [
    "unsupported event",
    (_, node) => {
      node.events!.onChange = node.events!.onClick;
    },
    "/events/onChange",
  ],
  [
    "incompatible assignment",
    (_, node) => {
      node.events!.onClick = [
        { action: "setState", target: "is-disabled", value: "wrong" },
      ];
    },
    "/events/onClick/0/value",
  ],
  [
    "unknown reset target",
    (_, node) => {
      node.events!.onClick = [{ action: "resetState", targets: ["missing"] }];
    },
    "/events/onClick/0/targets/0",
  ],
  [
    "unavailable event value",
    (_, node) => {
      node.events!.onClick = [
        { action: "setFromEvent", target: "is-disabled", value: "checked" },
      ];
    },
    "/events/onClick/0/value",
  ],
  [
    "unknown navigation target",
    (_, node) => {
      node.events!.onClick = [{ action: "navigate", screen: "missing" }];
    },
    "/events/onClick/0/screen",
  ],
  [
    "navigation before another action",
    (_, node) => {
      node.events!.onClick!.unshift({ action: "navigate", screen: "other" });
    },
    "/events/onClick/0",
  ],
  [
    "unsupported visibility",
    (_, node) => {
      node.visibleWhen = { state: "is-disabled", equals: "yes" };
    },
    "/visibleWhen",
  ],
  [
    "implicit external navigation",
    (_, node) => {
      node.props = { href: "https://example.test" };
    },
    "/events/onClick",
  ],
  [
    "file input",
    (_, node) => {
      node.component = "TextField";
      delete node.children;
      node.props = { inputProps: { type: "file" } };
    },
    "/props",
  ],
])("rejects %s with an actionable path", (_, change, suffix) => {
  const doc = example();
  change(doc, doc.screens[0].root);
  expect(() => validateRegistry(parse(doc))).toThrowError(
    expect.objectContaining({
      code: "SPEC_INTERACTION",
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          path: expect.stringMatching(new RegExp(suffix + "$")),
        }),
      ]),
    }),
  );
});

test("rejects raw handler props, arbitrary event actions, and unsafe keys", () => {
  const doc = example();
  doc.screens[0].root.props = { onClick: "alert(1)" };
  expect(() => parse(doc)).toThrowError(
    expect.objectContaining({ code: "SPEC_STRUCTURE" }),
  );
  delete doc.screens[0].root.props;
  const text = JSON.stringify(doc);
  expect(() =>
    parseMockup(text.replace('"toggleState"', '"invokeScript"')),
  ).toThrowError(expect.objectContaining({ code: "SPEC_STRUCTURE" }));
  expect(() =>
    parseMockup(text.replace('"disabled":{"state"', '"__proto__":{"state"')),
  ).toThrowError(expect.objectContaining({ code: "SPEC_STRUCTURE" }));
});

test("emits native ordered updates, mount defaults and maps interactive source", async () => {
  const doc = example();
  const node = doc.screens[0].root;
  node.visibleWhen = { state: "is-disabled", equals: false };
  node.events!.onClick!.push(
    { action: "toggleState", target: "is-disabled" },
    { action: "resetState", targets: ["is-disabled"] },
    { action: "navigate", screen: "other" },
  );
  const accepted = parse(doc);
  validateRegistry(accepted);
  const [screen] = emitScreens(accepted);
  const source = await format(screen.source, { parser: "typescript" });
  expect(
    await format(emitScreens(accepted)[0].source, { parser: "typescript" }),
  ).toBe(source);
  expect(
    source.match(/nextState\["is-disabled"\] = !nextState\["is-disabled"\]/g),
  ).toHaveLength(2);
  expect(source).toContain("setScreenState((previousState) =>");
  expect(source).toContain('onNavigate?.("other")');
  expect(source).toContain('mountState["is-disabled"]');
  expect(source).not.toMatch(/eval|mockup-engine|scenario ===/);
  const ranges = mapScreenSource(screen, source);
  for (const key of [
    "root/bindings/disabled",
    "root/events/onClick/0",
    "root/events/onClick/3",
    "root/visibleWhen",
    "state/0/initial",
    "state/0/type",
  ]) {
    expect(ranges.some(({ path }) => path === "/screens/0/" + key)).toBe(true);
  }
  expect(initialScreenState(accepted.screens[0], "disabled")).toEqual({
    "is-disabled": true,
  });
  expect(initialScreenState(accepted.screens[0], "baseline")).toEqual({
    "is-disabled": false,
  });
  expect(() => initialScreenState(accepted.screens[0], "missing")).toThrowError(
    expect.objectContaining({ code: "RENDER_SCENARIO" }),
  );
  expect(interactivePreviewEntry(accepted, emitScreens(accepted))).toContain(
    'scenario === "disabled" ? {"is-disabled":true}',
  );
});

test("explicit migration and targeted v2 revisions preserve unrelated screens", () => {
  const original = example();
  original.schemaVersion = 1;
  const first = original.screens[0];
  delete first.state;
  delete first.scenarios;
  delete first.root.bindings;
  delete first.root.events;
  const operations: RevisionOperation[] = [
    { op: "enableInteractions" },
    {
      op: "setStateDefinition",
      screenId: "main",
      state: { id: "is-disabled", type: "boolean", initial: false },
    },
    {
      op: "setBinding",
      nodeId: "action",
      property: "disabled",
      binding: { state: "is-disabled" },
    },
    {
      op: "setEvent",
      nodeId: "action",
      event: "onClick",
      actions: [{ action: "toggleState", target: "is-disabled" }],
    },
    {
      op: "setScenario",
      screenId: "main",
      scenario: {
        id: "disabled",
        name: "Disabled",
        overrides: { "is-disabled": true },
      },
    },
  ];
  expect(() =>
    applyRevisionPatch(original, schemaPatch(operations.slice(1))),
  ).toThrowError(expect.objectContaining({ code: "REVISION_OPERATION" }));
  const patch = applyRevisionPatch(original, schemaPatch(operations));
  validateRegistry(parse(patch.candidate));
  expect(original.schemaVersion).toBe(1);
  expect(patch.candidate.screens[1]).toEqual(original.screens[1]);
  expect(analyzeRevision(original, patch.candidate, patch)).toMatchObject({
    schemaVersionChanged: true,
    interactiveScreenChanges: [
      {
        screenId: "main",
        stateIds: ["is-disabled"],
        scenarioIds: ["disabled"],
      },
    ],
    interactiveNodeChanges: [
      { nodeId: "action", fields: ["bindings", "events"] },
    ],
  });
  const reverted = applyRevisionPatch(
    patch.candidate,
    schemaPatch([
      { op: "unsetBinding", nodeId: "action", property: "disabled" },
      { op: "unsetEvent", nodeId: "action", event: "onClick" },
      { op: "removeStateDefinition", screenId: "main", stateId: "is-disabled" },
      { op: "removeScenario", screenId: "main", scenarioId: "disabled" },
      { op: "setVisibility", nodeId: "action", condition: null },
    ]),
  );
  validateRegistry(parse(reverted.candidate));
});

let root: string;
let project: string;
let workspaces: Workspaces;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "interaction-unit-"));
  project = join(root, "demo");
  workspaces = new Workspaces(root, fakeNpm());
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function workspaceFixture(doc = example()) {
  const workspace = await workspaces.init("demo");
  await installComponentFixtures(project, workspace.dependencies);
  const file = join(root, "document.json");
  await writeFile(file, JSON.stringify(doc));
  await workspaces.spec("demo", { action: "create", file });
  return workspace;
}
const specBytes = () => readFile(join(project, "spec", "mockup.json"));
async function patchFile(id: string, operations: RevisionOperation[]) {
  const file = join(root, "proposal.json");
  await writeFile(file, JSON.stringify(schemaPatch(operations, id)));
  return file;
}

test("strict native callback validation maps incompatible installed declarations back to the event", async () => {
  const pins = (await workspaceFixture()).dependencies;
  const doc = example();
  doc.screens[0].state = [{ id: "text", type: "string", initial: "" }];
  doc.screens[0].scenarios = [];
  doc.screens[0].root = {
    id: "field",
    component: "TextField",
    bindings: { value: { state: "text" } },
    events: {
      onChange: [{ action: "setFromEvent", target: "text", value: "value" }],
    },
  };
  const valid = parse(doc);
  validateRegistry(valid);
  await validateMockupTypes(project, pins, valid);
  const native = join(project, "node_modules", "@mui/material", "index.d.ts");
  const original = await readFile(native, "utf8");
  await writeFile(
    native,
    original.replace(
      "target: { value: string }",
      "target: { checked: boolean }",
    ),
  );
  await expect(validateMockupTypes(project, pins, valid)).rejects.toMatchObject(
    {
      code: "SPEC_TYPE",
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          path: "/screens/0/root/events/onChange",
          nodeId: "field",
          screenId: "main",
        }),
      ]),
    },
  );
});

test("interactive revisions reject invalid behavior and stale bases and restore past snapshots", async () => {
  await workspaceFixture();
  const initial = (await readRevisionState(project)).record!.id;
  const before = await specBytes();
  const file = await patchFile(initial, [
    { op: "removeStateDefinition", screenId: "main", stateId: "is-disabled" },
  ]);
  await expect(
    workspaces.revision("demo", { action: "apply", file }),
  ).rejects.toMatchObject({ code: "SPEC_INTERACTION" });
  expect(await specBytes()).toEqual(before);
  await patchFile(initial, [
    {
      op: "setEvent",
      nodeId: "action",
      event: "onClick",
      actions: [{ action: "navigate", screen: "other" }],
    },
  ]);
  expect(
    await workspaces.revision("demo", { action: "preview", file }),
  ).toMatchObject({ status: "preview" });
  expect(await specBytes()).toEqual(before);
  await workspaces.revision("demo", { action: "apply", file });
  expect(await specBytes()).not.toEqual(before);
  await expect(
    workspaces.revision("demo", { action: "apply", file }),
  ).rejects.toMatchObject({ code: "REVISION_STALE" });
  await workspaces.revision("demo", { action: "restore", id: initial });
  expect(await specBytes()).toEqual(before);
  expect(await readdir(join(project, "revisions"))).toHaveLength(4);
});

test("explicit migration is published in history and can restore exact static v1 JSON", async () => {
  const doc = example();
  doc.schemaVersion = 1;
  doc.screens = [doc.screens[1]];
  await workspaceFixture(doc);
  const initial = (await readRevisionState(project)).record!.id;
  const before = await specBytes();
  const migration = await patchFile(initial, [{ op: "enableInteractions" }]);
  await workspaces.revision("demo", { action: "apply", file: migration });
  expect(
    (await readRevisionState(project)).accepted?.document.schemaVersion,
  ).toBe(2);
  await workspaces.revision("demo", { action: "restore", id: initial });
  expect(await specBytes()).toEqual(before);
});

test("scenario identity, freshness, and preservation follow effective initial state", async () => {
  const pins = (await workspaceFixture()).dependencies;
  const original = await specBytes();
  const dependencyNames = ["theme.json", "package.json", "package-lock.json"];
  const dependencies = await Promise.all(
    dependencyNames.map((file) => readFile(join(project, file))),
  );
  const generate = () =>
    workspaces.generation("demo", { action: "generate", force: false });
  await generate();
  const close = async () => {};
  const runtime = {
    startPreview: async () => ({ url: "http://127.0.0.1:3000/", close }),
    launchChromium: async () =>
      ({ version: () => "151.0", close }) as unknown as Browser,
    captureScreen: async (
      _browser: Browser,
      _origin: string,
      screen: GeneratedScreen,
    ) => {
      const png = Buffer.alloc(33);
      Buffer.from("89504e470d0a1a0a", "hex").copy(png);
      png.writeUInt32BE(13, 8);
      png.write("IHDR", 12);
      png.writeUInt32BE(screen.viewport.width, 16);
      png.writeUInt32BE(screen.viewport.height, 20);
      return { png, diagnostics: [], geometry: [] };
    },
  };
  const render = (scenario?: string) =>
    manageRendering(
      project,
      async () => pins,
      fakeNpm(),
      {
        action: "render",
        screen: "main",
        scenario,
        fullPage: false,
        instrument: true,
      },
      runtime,
    );
  await render();
  await render("baseline");
  await render("disabled");
  const output = join(project, "renders");
  const readManifest = async () =>
    parseRenderManifest(await readFile(join(output, "manifest.json")));
  const before = await readManifest();
  expect(before.screens).toHaveLength(3);
  expect(renderPaths("main", "disabled").screenshot).toBe(
    "screens/screen-main.scenario-disabled.png",
  );
  const defaultPath = join(output, renderPaths("main").screenshot);
  const initialDefault = await readFile(defaultPath);
  await expect(render("missing")).rejects.toMatchObject({
    code: "RENDER_SCENARIO",
  });
  expect(await specBytes()).toEqual(original);
  const id = (await readRevisionState(project)).record!.id;
  const edits = await patchFile(id, [
    {
      op: "setScenario",
      screenId: "main",
      scenario: {
        id: "disabled",
        name: "Changed",
        overrides: { "is-disabled": false },
      },
    },
  ]);
  await workspaces.revision("demo", { action: "apply", file: edits });
  await generate();
  expect(
    await workspaces.rendering("demo", { action: "inspect" }),
  ).toMatchObject({
    screens: [
      expect.objectContaining({ id: "main", freshness: "current" }),
      expect.objectContaining({ scenarioId: "baseline", freshness: "current" }),
      expect.objectContaining({ scenarioId: "disabled", freshness: "stale" }),
    ],
  });
  await render("disabled");
  const after = await readManifest();
  expect(after.screens.slice(0, 2)).toEqual(before.screens.slice(0, 2));
  expect(await readFile(defaultPath)).toEqual(initialDefault);
  expect(
    await Promise.all(
      dependencyNames.map((file) => readFile(join(project, file))),
    ),
  ).toEqual(dependencies);
});

test("CLI rejects a scenario without a screen as a structured usage error", () => {
  const cli = fileURLToPath(new URL("../engine/cli.ts", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [cli, "render", "demo", "--scenario", "open"],
    { encoding: "utf8" },
  );
  expect(result.status).toBe(2);
  expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "USAGE" } });
}, 10_000);
