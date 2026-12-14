import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { withMockLink } from "./mock-link.ts";
import {
  mockupLimits,
  parseMockup,
  validateRegistry,
  type MockupNode,
} from "../engine/mockup.ts";
import { components, componentEntry } from "../registry/components.ts";
import { Workspaces } from "../engine/workspaces.ts";
import { fakeNpm, installComponentFixtures } from "./fixtures.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat) };
});

const demo = (root: MockupNode) => ({
  schemaVersion: 1,
  id: "demo",
  name: "Demo",
  screens: [
    { id: "main", name: "Main", viewport: { width: 640, height: 480 }, root },
  ],
});
const node = (id: string, component = "Button"): MockupNode => ({
  id,
  component,
});
const parse = (root: MockupNode) => parseMockup(JSON.stringify(demo(root)));

test("accepts multiple screens, literal text, nesting, ordered children and element props", async () => {
  const fixture = await readFile(
    new URL("./fixtures/mockups/employee-directory.json", import.meta.url),
    "utf8",
  );
  const mockup = parseMockup(fixture);
  expect(mockup.screens).toHaveLength(2);
  expect(validateRegistry(mockup)).toEqual([]);
  const child = node("child", "Typography");
  const icon = node("plus", "icon:Add");
  const root = {
    ...node("root"),
    children: ["<strong>{name}</strong>", child, "last"],
    elements: { startIcon: icon },
  };
  expect(parse(root).screens[0].root).toEqual(root);
});

test("rejects duplicate node IDs across screens and through element nodes", () => {
  const first = demo(node("root"));
  first.screens.push({ ...first.screens[0], id: "other" });
  expect(() => parseMockup(JSON.stringify(first))).toThrowError(
    expect.objectContaining({
      diagnostics: [
        expect.objectContaining({ path: "/screens/1/root/id", nodeId: "root" }),
      ],
    }),
  );
  expect(() =>
    parse({
      ...node("root"),
      elements: { startIcon: node("same", "icon:Add") },
      children: [node("same")],
    }),
  ).toThrowError(
    expect.objectContaining({
      diagnostics: [
        expect.objectContaining({
          path: "/screens/0/root/children/0/id",
          nodeId: "same",
        }),
      ],
    }),
  );
});

test.each(["bad/id", "UPPER", "a\n", ""])(
  "rejects invalid screen ID %j",
  (id) => {
    const document = demo(node("root"));
    document.screens[0].id = id;
    expect(() => parseMockup(JSON.stringify(document))).toThrowError(
      expect.objectContaining({ code: "SPEC_STRUCTURE" }),
    );
  },
);

test("requires unique screen IDs and validates viewport bounds", () => {
  const document = demo(node("first"));
  document.screens.push({ ...document.screens[0], root: node("second") });
  expect(() => parseMockup(JSON.stringify(document))).toThrowError(
    expect.objectContaining({
      diagnostics: [expect.objectContaining({ path: "/screens/1/id" })],
    }),
  );
  document.screens.pop();
  document.screens[0].viewport.height = 8193;
  expect(() => parseMockup(JSON.stringify(document))).toThrowError(
    expect.objectContaining({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ path: "/screens/0/viewport/height" }),
      ]),
    }),
  );
});

test.each([
  ['"onClick":"alert(1)"', "/props/onClick"],
  ['"ref":"ref"', "/props/ref"],
  ['"children":"shadowed"', "/props/children"],
  ['"key":"runtime-key"', "/props/key"],
  [
    '"dangerouslySetInnerHTML":{"__html":"bad"}',
    "/props/dangerouslySetInnerHTML",
  ],
  ['"href":"java\\tscript:alert(1)"', "/props/href"],
  ['"sx":{"nested":{"__proto__":{}}}', "/props/sx/nested/__proto__"],
  ['"slotProps":{"root":{"onClick":"code"}}', "/props/slotProps"],
  ['"component":"script"', "/props/component"],
])("rejects unsafe properties and keys: %s", (raw, suffix) => {
  const base = JSON.stringify(demo(node("root")));
  const text = base.replace(
    '"component":"Button"',
    `"component":"Button","props":{${raw}}`,
  );
  expect(() => parseMockup(text)).toThrowError(
    expect.objectContaining({
      diagnostics: [
        expect.objectContaining({ path: `/screens/0/root${suffix}` }),
      ],
    }),
  );
});

test("rejects conflicting props and element props", () => {
  expect(() =>
    parse({
      ...node("root"),
      props: { startIcon: "?" },
      elements: { startIcon: node("plus", "icon:Add") },
    }),
  ).toThrowError(
    expect.objectContaining({
      diagnostics: [
        expect.objectContaining({ path: "/screens/0/root/elements/startIcon" }),
      ],
    }),
  );
});

test("enforces bytes, semantic component depth, and total node count", () => {
  expect(() => parseMockup(" ".repeat(mockupLimits.bytes + 1))).toThrowError(
    expect.objectContaining({
      diagnostics: [
        expect.objectContaining({ message: expect.stringContaining("bytes") }),
      ],
    }),
  );
  let root = node("last", "Box");
  for (let index = 0; index < mockupLimits.nodeDepth; index++)
    root = { ...node(`box-${index}`, "Box"), children: [root] };
  expect(() => parse(root)).toThrowError(
    expect.objectContaining({
      diagnostics: [
        expect.objectContaining({
          message: expect.stringContaining("Component depth"),
        }),
      ],
    }),
  );
  const children = Array.from({ length: mockupLimits.nodes }, (_, index) =>
    node(`b-${index}`),
  );
  expect(() => parse({ ...node("box", "Box"), children })).toThrowError(
    expect.objectContaining({
      diagnostics: [
        expect.objectContaining({
          message: expect.stringContaining("component nodes"),
        }),
      ],
    }),
  );
});

test.each([
  [node("root", "Unknown"), "not registered"],
  [node("root", "TablePagination"), "requires an executable"],
  [
    { ...node("root", "TableRow"), children: [node("cell", "TableCell")] },
    "Expected direct child",
  ],
  [{ ...node("root", "Tooltip"), children: ["text alone"] }, "exactly one"],
  [
    { ...node("root", "Select"), props: { native: true } },
    "options are deferred",
  ],
  [
    { ...node("root"), elements: { madeUp: node("icon", "icon:Add") } },
    "not registered",
  ],
] satisfies [MockupNode, string][])(
  "rejects unsupported configuration for %j",
  (root, message) => {
    expect(() => validateRegistry(parse(root))).toThrowError(
      expect.objectContaining({
        code: "SPEC_REGISTRY",
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringContaining(message),
          }),
        ]),
      }),
    );
  },
);

test("provides advisory guidance separately from errors", () => {
  expect(validateRegistry(parse(node("root", "IconButton")))).toMatchObject([
    { nodeId: "root", message: expect.stringContaining("accessible name") },
  ]);
});

test("registry identities, imports, and composition references are consistent", () => {
  expect(new Set(components.map(({ id }) => id)).size).toBe(components.length);
  for (const entry of components) {
    expect(entry.exportName).toBe(entry.id);
    expect(entry.package).toBe("@mui/material");
    for (const id of [
      ...(entry.allowedParents ?? []),
      ...(entry.allowedChildren ?? []),
    ])
      expect(componentEntry(id)).toBeDefined();
  }
  expect(componentEntry("icon:Add")).toMatchObject({
    module: "@mui/icons-material/Add",
    exportName: "default",
  });
  expect(componentEntry("icon:../../Add")).toBeUndefined();
});

let scratch: string;
let root: string;
let project: string;
let workspaces: Workspaces;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "mockup-unit-"));
  root = join(scratch, "workspaces");
  project = join(root, "demo");
  workspaces = new Workspaces(root, fakeNpm());
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

async function mockInstalledTypes() {
  const workspace = await workspaces.init("demo");
  await installComponentFixtures(project, workspace.dependencies);
}

async function candidate(name: string, value: MockupNode) {
  const path = join(scratch, name + ".json");
  await writeFile(path, JSON.stringify(demo(value)));
  return path;
}

test("inspects local exports and concise advisory types from overloads and inherited props", async () => {
  await mockInstalledTypes();
  const button = await workspaces.component("demo", "Button");
  expect(button).toMatchObject({
    availability: "available",
    metadata: {
      status: "extracted",
      properties: expect.arrayContaining([
        {
          name: "variant",
          required: false,
          types: ["string"],
          literals: ["text", "outlined", "contained"],
          description: "Visual treatment.",
        },
        expect.objectContaining({
          name: "disabled",
          required: false,
          types: ["boolean"],
        }),
        expect.objectContaining({
          name: "href",
          required: false,
          types: ["string"],
        }),
        expect.objectContaining({ name: "legacy", deprecated: true }),
      ]),
    },
  });
  expect(await workspaces.component("demo", "Dialog")).toMatchObject({
    metadata: {
      properties: expect.arrayContaining([
        expect.objectContaining({ name: "open", required: true }),
      ]),
    },
  });
  expect(await workspaces.component("demo", "Box")).toMatchObject({
    availability: "available",
    metadata: { status: "unknown" },
  });
  expect(await workspaces.component("demo", "Paper")).toMatchObject({
    availability: "unavailable",
    metadata: { status: "unavailable" },
  });
  expect(await workspaces.component("demo", "icon:Add")).toMatchObject({
    availability: "available",
  });
  expect(await workspaces.component("demo", "icon:NoSuchIcon")).toMatchObject({
    availability: "unavailable",
  });
  expect(await workspaces.component("demo")).toMatchObject({
    components: expect.arrayContaining([
      {
        id: "Button",
        category: "input",
        support: "static",
        availability: "available",
      },
    ]),
  });
});

test("checks JSX usage and maps diagnostics to element node IDs and property paths", async () => {
  await mockInstalledTypes();
  const bad = await candidate("invalid", {
    ...node("root"),
    elements: {
      startIcon: { ...node("plus", "icon:Add"), props: { color: 42 } },
    },
  });
  await expect(
    workspaces.spec("demo", { action: "validate", file: bad }),
  ).rejects.toMatchObject({
    code: "SPEC_TYPE",
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        path: "/screens/0/root/elements/startIcon/props/color",
        nodeId: "plus",
      }),
    ]),
  });
  const missing = await candidate("missing", node("root", "icon:Missing"));
  await expect(
    workspaces.spec("demo", { action: "validate", file: missing }),
  ).rejects.toMatchObject({
    code: "SPEC_EXPORT",
    diagnostics: [
      expect.objectContaining({
        path: "/screens/0/root/component",
        nodeId: "root",
      }),
    ],
  });
});

test("creates only the initial document and preserves it, theme files, and dependency files", async () => {
  await mockInstalledTypes();
  const files = [
    "package.json",
    "package-lock.json",
    "theme.json",
    "src/theme.ts",
  ];
  const snapshot = () =>
    Promise.all(files.map((file) => readFile(join(project, file))));
  const original = await snapshot();
  const valid = await candidate("valid", {
    ...node("root"),
    props: { variant: "contained" },
    children: ["A < B"],
    elements: { startIcon: node("plus", "icon:Add") },
  });
  const bad = await candidate("bad", {
    ...node("other"),
    props: { variant: "unsupported" },
  });
  expect(await workspaces.spec("demo", { action: "inspect" })).toEqual({
    status: "missing",
    document: null,
  });
  await expect(
    workspaces.spec("demo", { action: "create", file: bad }),
  ).rejects.toMatchObject({ code: "SPEC_TYPE" });
  expect(await readdir(project)).not.toContain("spec");
  expect(
    await workspaces.spec("demo", { action: "create", file: valid }),
  ).toMatchObject({ status: "created" });
  await expect(
    workspaces.spec("demo", { action: "create", file: valid }),
  ).rejects.toMatchObject({ code: "SPEC_EXISTS" });
  await expect(
    workspaces.spec("demo", { action: "validate", file: bad }),
  ).rejects.toMatchObject({ code: "SPEC_TYPE" });
  expect(await readFile(join(project, "spec/mockup.json"))).toEqual(
    await readFile(valid),
  );
  expect(await snapshot()).toEqual(original);
  expect(await readdir(join(project, "spec"))).toEqual(["mockup.json"]);
});

test("simultaneous initial creates publish at most one accepted document", async () => {
  await mockInstalledTypes();
  const file = await candidate("valid", node("root"));
  const result = await Promise.allSettled([
    workspaces.spec("demo", { action: "create", file }),
    workspaces.spec("demo", { action: "create", file }),
  ]);
  expect(result.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  expect(result.find(({ status }) => status === "rejected")).toMatchObject({
    reason: { code: expect.stringMatching(/^(SPEC_EXISTS|REVISION_PENDING)$/) },
  });
});

test("detects missing declarations and rejects a symlinked specification directory", async () => {
  await workspaces.init("demo");
  expect(await workspaces.component("demo", "Button")).toMatchObject({
    availability: "unknown",
    metadata: { status: "unknown" },
  });
  const outside = join(scratch, "outside");
  await mkdir(outside);
  await withMockLink(join(project, "spec"), async () => {
    await expect(
      workspaces.spec("demo", { action: "inspect" }),
    ).rejects.toMatchObject({ code: "SPEC_ENVIRONMENT" });
  });
  expect(await readdir(outside)).toEqual([]);
});

test("rejects a linked specification as JSON input", async () => {
  await workspaces.init("demo");
  const file = join(scratch, "linked.json");
  await withMockLink(file, async () => {
    await expect(
      workspaces.spec("demo", { action: "validate", file }),
    ).rejects.toMatchObject({ code: "SPEC_ENVIRONMENT" });
  });
});

test("CLI returns JSON results and actionable error diagnostics", async () => {
  await mockInstalledTypes();
  const cli = fileURLToPath(new URL("../engine/cli.ts", import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      env: { ...process.env, MUI_WORKSPACES_DIR: root },
    });
  const inspected = run("component", "inspect", "demo", "Button");
  expect(inspected.status, inspected.stderr).toBe(0);
  expect(JSON.parse(inspected.stdout)).toMatchObject({
    id: "Button",
    availability: "available",
  });
  const bad = await candidate("bad", node("root", "Unregistered"));
  const result = run("spec", "validate", "demo", "--file", bad);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(JSON.parse(result.stderr)).toMatchObject({
    error: {
      code: "SPEC_REGISTRY",
      diagnostics: [
        expect.objectContaining({
          nodeId: "root",
          path: "/screens/0/root/component",
        }),
      ],
    },
  });
});
