import ts from "typescript";
import { componentEntry, type ComponentEntry } from "../registry/components.ts";
import {
  conditionSource,
  interactionHandler,
  screenBehaviorSource,
  screenBinding,
} from "./interaction-source.ts";
import type { Action, EventName, StateType } from "./interaction-types.ts";
import { at, type JsonValue } from "./json-validation.ts";
import { mockupNodes, type Mockup, type MockupNode } from "./mockup.ts";
import { CommandError } from "./npm.ts";

export interface SourceRange {
  start: number;
  end: number;
  path: string;
  nodeId: string;
  component: string;
}

export function screenExportName(id: string): string {
  // Hyphens before letters become uppercase boundaries. Other hyphens
  // become underscores, preserving repeated/trailing and numeric boundaries.
  const name = id
    .replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
    .replaceAll("-", "_");
  return name[0].toUpperCase() + name.slice(1) + "Screen";
}

export function screenFile(id: string): string {
  return `screens/screen-${id}.tsx`;
}

function literal(value: JsonValue): string {
  if (Object.is(value, -0)) return "-0";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(literal).join(", ")}]`;
  return `{${Object.entries(value)
    .map(([key, item]) => `${JSON.stringify(key)}: ${literal(item)}`)
    .join(", ")}}`;
}

function screenImports(entries: readonly ComponentEntry[], exportName: string) {
  const aliases = new Map<string, string>();
  const used = new Set([exportName]);
  const imports = new Map<string, { named: string[]; defaultName?: string }>();
  for (const entry of entries) {
    const base =
      entry.exportName === "default"
        ? entry.id.slice("icon:".length) + "Icon"
        : entry.exportName;
    let alias = base;
    for (let suffix = 2; used.has(alias); suffix++) alias = `${base}$${suffix}`;
    aliases.set(entry.id, alias);
    used.add(alias);
    const binding = imports.get(entry.module) ?? { named: [] };
    if (entry.exportName === "default") binding.defaultName = alias;
    else
      binding.named.push(
        alias === entry.exportName ? alias : `${entry.exportName} as ${alias}`,
      );
    imports.set(entry.module, binding);
  }
  const source = [...imports.keys()]
    .sort()
    .map((module) => {
      const { named, defaultName } = imports.get(module)!;
      const bindings = [
        defaultName,
        named.length ? `{ ${named.join(", ")} }` : undefined,
      ]
        .filter(Boolean)
        .join(", ");
      return `import ${bindings} from ${JSON.stringify(module)};\n`;
    })
    .join("");
  return { aliases, source };
}

function emitNode(
  node: MockupNode,
  aliases: ReadonlyMap<string, string>,
  instrument?: (node: MockupNode) => boolean,
  stateTypes?: ReadonlyMap<string, StateType>,
): string {
  const alias = aliases.get(node.component);
  const props = Object.entries(node.props ?? {}).map(([key, value]) => {
    if (value === true) return key;
    if (
      typeof value === "string" &&
      /^[a-zA-Z0-9 _#.\/-]+$/.test(value) &&
      !/[\r\n]/.test(value)
    ) {
      return `${key}=${literal(value)}`;
    }
    return `${key}={${literal(value)}}`;
  });
  const elements = Object.entries(node.elements ?? {}).map(
    ([key, child]) =>
      `${key}={${emitConditional(child, aliases, instrument, stateTypes)}}`,
  );
  const bindings = Object.entries(node.bindings ?? {}).map(
    ([key, binding]) => `${key}={${screenBinding(binding.state)}}`,
  );
  const events = Object.entries(node.events ?? {}).map(
    ([key, actions]) =>
      `${key}={${interactionHandler(node.component, key as EventName, actions, stateTypes?.get(node.bindings?.value?.state ?? ""))}}`,
  );

  if (
    instrument?.(node) &&
    !Object.hasOwn(node.props ?? {}, "data-mockup-id")
  ) {
    props.push(`data-mockup-id=${literal(node.id)}`);
  }
  const attributes = [...props, ...elements, ...bindings, ...events]
    .map((property) => " " + property)
    .join("");
  if (!node.children?.length) return `<${alias}${attributes} />`;
  const children = node.children
    .map((child) => {
      if (typeof child !== "string")
        return child.visibleWhen
          ? `{${emitConditional(child, aliases, instrument, stateTypes)}}`
          : emitNode(child, aliases, instrument, stateTypes);
      // Prettier can merge adjacent JSX {" "} expressions into one raw space.
      // A static template literal preserves each authored whitespace-only child.
      const text = literal(child);
      return child.length && !child.trim()
        ? "{`" + text.slice(1, -1) + "`}"
        : `{${text}}`;
    })
    .join("");
  return `<${alias}${attributes}>${children}</${alias}>`;
}

function emitConditional(
  node: MockupNode,
  aliases: ReadonlyMap<string, string>,
  instrument?: (node: MockupNode) => boolean,
  stateTypes?: ReadonlyMap<string, StateType>,
) {
  const jsx = emitNode(node, aliases, instrument, stateTypes);
  return node.visibleWhen
    ? `${conditionSource(node.visibleWhen)} ? (${jsx}) : null`
    : jsx;
}

export function emitScreens(
  document: Mockup,
  instrument?: (node: MockupNode) => boolean,
) {
  const locations = [...mockupNodes(document)];
  return document.screens.map((screen, index) => {
    const root = `/screens/${index}/root`;
    const nodes = locations.filter(
      ({ path }) => path === root || path.startsWith(root + "/"),
    );
    const entries = [...new Set(nodes.map(({ node }) => node.component))]
      .sort()
      .map((id) => {
        const entry = componentEntry(id);
        if (!entry)
          throw new CommandError("SPEC_REGISTRY", `Unknown component ${id}.`);
        return entry;
      });
    const exportName = screenExportName(screen.id);
    const imports = screenImports(entries, exportName);
    const actions = nodes.flatMap(({ node }) =>
      Object.values(node.events ?? {}).flat(),
    );
    const behavior = screenBehaviorSource(
      screen,
      actions.some(({ action }) => action === "navigate"),
      actions.some(({ action }) => action === "resetState"),
    );
    const stateTypes = new Map(
      (screen.state ?? []).map(({ id, type }) => [id, type]),
    );
    const source = `${imports.source}${behavior.imports}
${behavior.declarations}export function ${exportName}(${behavior.parameters}) {
${behavior.setup}  return (${emitConditional(screen.root, imports.aliases, instrument, stateTypes)});
}
`;

    return {
      id: screen.id,
      viewport: screen.viewport,
      exportName,
      file: screenFile(screen.id),
      source,
      entries,
      nodes,
      root,
      state: screen.state,
    };
  });
}

export type ScreenSource = ReturnType<typeof emitScreens>[number];

function unwrap(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

// Derive offsets from the exact text being checked or published. Formatting
// changes trivia and wrapping, while the emitted JSX and JSON structure stays.
export function mapScreenSource(
  screen: ScreenSource,
  source: string,
): SourceRange[] {
  const file = ts.createSourceFile(
    screen.file,
    source,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.TSX,
  );
  const ranges: SourceRange[] = [];
  const mismatch = (path: string): never => {
    throw new CommandError(
      "GENERATION_MAPPING",
      `Cannot map emitted JSX at ${screen.file} ${path}.`,
    );
  };

  function mark(syntax: ts.Node, path: string, node: MockupNode) {
    ranges.push({
      start: syntax.getStart(file),
      end: syntax.getEnd(),
      path,
      nodeId: node.id,
      component: node.component,
    });
  }

  function json(syntax: ts.Expression, path: string, node: MockupNode) {
    syntax = unwrap(syntax);
    if (ts.isObjectLiteralExpression(syntax)) {
      for (const property of syntax.properties) {
        if (
          !ts.isPropertyAssignment(property) ||
          !(
            ts.isStringLiteral(property.name) ||
            ts.isIdentifier(property.name) ||
            ts.isNumericLiteral(property.name)
          )
        )
          continue;
        const child = at(path, property.name.text);
        json(property.initializer, child, node);
        mark(property, child, node);
      }
    } else if (ts.isArrayLiteralExpression(syntax)) {
      for (const [index, item] of syntax.elements.entries())
        json(item, at(path, index), node);
    }
    mark(syntax, path, node);
  }

  function eventRanges(
    syntax: ts.Expression,
    path: string,
    node: MockupNode,
    actions: Action[],
  ) {
    const handler = unwrap(syntax);
    if (!ts.isArrowFunction(handler) || !ts.isBlock(handler.body)) return;
    const calls = handler.body.statements.flatMap((statement) =>
      ts.isExpressionStatement(statement) &&
      ts.isCallExpression(statement.expression)
        ? [statement.expression]
        : [],
    );
    const update = calls.find(
      (call) =>
        ts.isIdentifier(call.expression) &&
        call.expression.text === "setScreenState",
    )?.arguments[0];
    const mutations =
      update && ts.isArrowFunction(update) && ts.isBlock(update.body)
        ? update.body.statements.filter(ts.isExpressionStatement)
        : [];
    let index = 0;
    actions.forEach((action, i) => {
      if (action.action === "navigate") {
        const call = calls.find(
          (call) =>
            ts.isIdentifier(call.expression) &&
            call.expression.text === "onNavigate",
        );
        if (call) mark(call, at(path, i), node);
      } else {
        const count =
          action.action === "resetState" ? action.targets.length : 1;
        for (const statement of mutations.slice(index, index + count))
          mark(statement, at(path, i), node);
        index += count;
      }
    });
  }

  function jsx(syntax: ts.Expression, path: string, node: MockupNode) {
    let element = unwrap(syntax);
    if (node.visibleWhen && ts.isConditionalExpression(element)) {
      mark(element.condition, at(path, "visibleWhen"), node);
      element = unwrap(element.whenTrue);
    }
    if (!ts.isJsxElement(element) && !ts.isJsxSelfClosingElement(element))
      return mismatch(path);
    const opening = ts.isJsxElement(element) ? element.openingElement : element;
    for (const attribute of opening.attributes.properties) {
      if (!ts.isJsxAttribute(attribute)) return mismatch(path);
      const key = attribute.name.getText(file);
      const child =
        node.elements && Object.hasOwn(node.elements, key)
          ? node.elements[key]
          : undefined;
      const kind = child
        ? "elements"
        : Object.hasOwn(node.bindings ?? {}, key)
          ? "bindings"
          : Object.hasOwn(node.events ?? {}, key)
            ? "events"
            : "props";
      const attributePath = at(at(path, kind), key);
      const initial = attribute.initializer;
      const expression =
        initial && ts.isJsxExpression(initial) ? initial.expression : undefined;
      if (child) {
        if (!expression) return mismatch(attributePath);
        jsx(expression, attributePath, child);
      } else if (expression) {
        if (kind === "events")
          eventRanges(
            expression,
            attributePath,
            node,
            node.events![key as EventName]!,
          );
        json(expression, attributePath, node);
      }
      mark(attribute, attributePath, node);
    }
    const expected = node.children ?? [];
    const children = ts.isJsxElement(element)
      ? element.children.filter(
          (child) =>
            !ts.isJsxText(child) || Boolean(child.getText(file).trim()),
        )
      : [];
    if (children.length !== expected.length) return mismatch(path);
    for (const [index, child] of children.entries()) {
      const childPath = at(at(path, "children"), index);
      const specChild = expected[index];
      if (typeof specChild === "string") mark(child, childPath, node);
      else if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child))
        jsx(child, childPath, specChild);
      else if (ts.isJsxExpression(child) && child.expression)
        jsx(child.expression, childPath, specChild);
      else return mismatch(childPath);
    }
    mark(element, path, node);
  }

  const fn = file.statements.find(ts.isFunctionDeclaration);
  const returned = fn?.body?.statements.find(ts.isReturnStatement)?.expression;
  if (!returned) return mismatch(screen.root);
  const root = screen.nodes[0].node;
  jsx(returned, screen.root, root);
  const screenPath = screen.root.slice(0, -"/root".length);
  for (const statement of file.statements) {
    if (
      ts.isInterfaceDeclaration(statement) &&
      statement.name.text === "ScreenState"
    ) {
      for (const member of statement.members) {
        if (
          !ts.isPropertySignature(member) ||
          !(ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))
        )
          continue;
        const id = member.name.text;
        const index =
          screen.state?.findIndex((definition) => definition.id === id) ?? -1;
        if (index >= 0) mark(member, `${screenPath}/state/${index}/type`, root);
      }
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        !ts.isIdentifier(declaration.name) ||
        declaration.name.text !== "defaults" ||
        !declaration.initializer ||
        !ts.isObjectLiteralExpression(declaration.initializer)
      )
        continue;
      for (const property of declaration.initializer.properties) {
        if (
          !ts.isPropertyAssignment(property) ||
          !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
        )
          continue;
        const id = property.name.text;
        const index =
          screen.state?.findIndex((definition) => definition.id === id) ?? -1;
        if (index >= 0)
          mark(property, `${screenPath}/state/${index}/initial`, root);
      }
    }
  }
  return ranges;
}
