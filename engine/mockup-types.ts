import { join, relative, sep } from "node:path";
import ts from "typescript";
import { inspectDeclarations } from "./component-types.ts";
import { at } from "./json-validation.ts";
import { SpecError, type Mockup, type SpecDiagnostic } from "./mockup.ts";
import type { Dependencies } from "./resolution.ts";
import {
  emitScreens,
  mapScreenSource,
  type ScreenSource,
  type SourceRange,
} from "./screen-source.ts";

export interface MappedScreen {
  screen: ScreenSource;
  source: string;
  ranges: SourceRange[];
}

export async function validateScreenSources(
  workspace: string,
  dependencies: Dependencies,
  screens: readonly MappedScreen[],
  extra: ReadonlyMap<string, string> = new Map(),
) {
  const paths = screens.map(
    (item) =>
      [join(workspace, "src", "generated", item.screen.file), item] as const,
  );
  const sources = new Map([
    ...extra,
    ...paths.map(([path, item]) => [path, item.source] as const),
  ]);
  const entries = [
    ...new Map(
      screens.flatMap(({ screen }) =>
        screen.entries.map((entry) => [entry.id, entry] as const),
      ),
    ).values(),
  ];
  const model = await inspectDeclarations(
    workspace,
    dependencies,
    entries,
    sources,
  );
  const mapped = new Map(
    paths.map(([path, item]) => [model.pathKey(path), item]),
  );
  const availability = new Map(
    entries.map((entry) => [entry.id, model.status(entry)]),
  );
  const missing: SpecDiagnostic[] = [];
  const unknown: SpecDiagnostic[] = [];
  const locations = screens.flatMap(({ screen }) => screen.nodes);
  for (const { node, path } of locations) {
    const status = availability.get(node.component)!;
    if (status.availability === "available") continue;
    (status.availability === "unknown" ? unknown : missing).push({
      path: at(path, "component"),
      nodeId: node.id,
      component: node.component,
      message: status.reason ?? "Component export could not be verified.",
    });
  }
  if (unknown.length)
    throw new SpecError(
      "SPEC_ENVIRONMENT",
      "Cannot verify workspace component declarations. Restore workspace dependencies.",
      unknown,
    );
  if (missing.length)
    throw new SpecError(
      "SPEC_EXPORT",
      "Installed packages do not declare the requested component exports.",
      missing,
    );

  const nodes = new Map(
    locations.map((location) => [location.node.id, location]),
  );
  const errors = ts.getPreEmitDiagnostics(model.program).map((diagnostic) => {
    const item =
      diagnostic.file && mapped.get(model.pathKey(diagnostic.file.fileName));
    const offset = diagnostic.start;
    const range =
      offset === undefined
        ? undefined
        : item?.ranges.find(
            ({ start, end }) => start <= offset && offset < end,
          );
    const location = range && nodes.get(range.nodeId);
    const message = ts.flattenDiagnosticMessageText(
      diagnostic.messageText,
      "\n",
    );
    let path = range?.path ?? item?.screen.root ?? "/";
    if (location && location.path === path) {
      const mentioned = new Set(
        [...message.matchAll(/\b[Pp]roperty '([^']+)'/g)].map(
          (match) => match[1],
        ),
      );
      const attributes = [
        ...Object.keys(location.node.props ?? {}).map((key) => ({
          key,
          field: "props",
        })),
        ...Object.keys(location.node.bindings ?? {}).map((key) => ({
          key,
          field: "bindings",
        })),
        ...Object.keys(location.node.events ?? {}).map((key) => ({
          key,
          field: "events",
        })),
        ...Object.keys(location.node.elements ?? {}).map((key) => ({
          key,
          field: "elements",
        })),
      ].filter(({ key }) => mentioned.has(key));
      if (attributes.length === 1)
        path = at(at(path, attributes[0].field), attributes[0].key);
    }
    const file =
      diagnostic.file &&
      relative(workspace, diagnostic.file.fileName).split(sep).join("/");
    const position =
      diagnostic.file && offset !== undefined
        ? diagnostic.file.getLineAndCharacterOfPosition(offset)
        : undefined;
    return {
      path,
      nodeId: range?.nodeId,
      component: range?.component,
      screenId: item?.screen.id,
      file,
      line: position && position.line + 1,
      column: position && position.character + 1,
      tsCode: diagnostic.code,
      message,
    };
  });
  if (errors.length)
    throw new SpecError(
      "SPEC_TYPE",
      "Mockup is incompatible with the workspace's installed types.",
      errors,
    );
}

export async function validateMockupTypes(
  workspace: string,
  dependencies: Dependencies,
  document: Mockup,
) {
  const screens = emitScreens(document).map((screen) => ({
    screen,
    source: screen.source,
    ranges: mapScreenSource(screen, screen.source),
  }));
  await validateScreenSources(workspace, dependencies, screens);
}
