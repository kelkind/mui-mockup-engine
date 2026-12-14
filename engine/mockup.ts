import { Ajv } from "ajv";
import schema from "../schemas/mockup.v1.json" with { type: "json" };
import {
  at,
  schemaDiagnostic,
  unsafeJson,
  type JsonObject,
  type JsonValue,
} from "./json-validation.ts";
import { CommandError } from "./npm.ts";
import interactiveSchema from "../schemas/mockup.v2.json" with { type: "json" };
import type {
  Action,
  Binding,
  EventName,
  Scenario,
  StateDefinition,
  VisibilityCondition,
} from "./interaction-types.ts";
import { validateInteractions } from "./interactions.ts";
import { componentEntry } from "../registry/components.ts";

export interface MockupNode {
  id: string;
  component: string;
  props?: JsonObject;
  children?: (string | MockupNode)[];
  elements?: Record<string, MockupNode>;
  bindings?: Record<string, Binding>;
  events?: Partial<Record<EventName, Action[]>>;
  visibleWhen?: VisibilityCondition;
}

export interface MockupScreen {
  id: string;
  name: string;
  viewport: { width: number; height: number };
  root: MockupNode;
  state?: StateDefinition[];
  scenarios?: Scenario[];
}

export interface Mockup {
  schemaVersion: 1 | 2;
  id: string;
  name: string;
  screens: MockupScreen[];
}

export interface SpecDiagnostic {
  path: string;
  message: string;
  nodeId?: string;
  component?: string;
  tsCode?: number;
  operationIndex?: number;
  operation?: string;
  operationIndexes?: number[];
  screenId?: string;
  file?: string;
  line?: number;
  column?: number;
}

export class SpecError extends CommandError {
  readonly diagnostics: readonly SpecDiagnostic[];

  constructor(
    code: string,
    message: string,
    diagnostics: readonly SpecDiagnostic[],
  ) {
    super(code, message);
    this.diagnostics = diagnostics;
  }
}

export const mockupLimits = {
  bytes: 256 * 1024,
  jsonDepth: 80,
  nodeDepth: 32,
  nodes: 500,
};

const ajv = new Ajv({
  allErrors: true,
  ownProperties: true,
  allowUnionTypes: true,
});
const staticValidation = ajv.compile<Mockup>(schema);
const interactiveValidation = ajv.compile<Mockup>(interactiveSchema);

export interface NodeLocation {
  node: MockupNode;
  path: string;
  parent?: MockupNode;
  depth: number;
}

export function* mockupNodes(document: Mockup): Generator<NodeLocation> {
  function* visit(location: NodeLocation): Generator<NodeLocation> {
    yield location;
    const { node, path, depth } = location;
    for (const [key, value] of Object.entries(node.elements ?? {})) {
      yield* visit({
        node: value,
        path: at(at(path, "elements"), key),
        parent: node,
        depth: depth + 1,
      });
    }
    for (const [index, child] of (node.children ?? []).entries()) {
      if (typeof child !== "string") {
        yield* visit({
          node: child,
          path: at(at(path, "children"), index),
          parent: node,
          depth: depth + 1,
        });
      }
    }
  }
  for (const [index, screen] of document.screens.entries()) {
    yield* visit({
      node: screen.root,
      path: `/screens/${index}/root`,
      depth: 1,
    });
  }
}

const reserved = new Set([
  "key",
  "children",
  "ref",
  "dangerouslysetinnerhtml",
  "data-mockup-id",
  "innerhtml",
  "outerhtml",
  "__html",
  "srcdoc",
  "slots",
  "slotprops",
  "components",
  "componentsprops",
  "inputcomponent",
  "as",
  "is",
  "$expr",
  "$expression",
  "render",
  "rendervalue",
  "renderoption",
  "renderinput",
  "valuelabelformat",
]);
const staticTags = new Set([
  "div",
  "span",
  "main",
  "section",
  "article",
  "header",
  "footer",
  "nav",
  "aside",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "label",
  "a",
  "button",
]);
const urlProps = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "poster",
  "xlinkhref",
]);

function propsIssue(
  value: JsonValue,
  path: string,
  top = false,
): SpecDiagnostic | undefined {
  if (value === null || typeof value !== "object") return;
  for (const [key, val] of Object.entries(value)) {
    const next = at(path, key);
    const lower = key.toLowerCase();
    if (
      reserved.has(lower) ||
      /^on[a-z]/i.test(key) ||
      lower === "srcset" ||
      (lower === "component" &&
        (!top || typeof val !== "string" || !staticTags.has(val)))
    ) {
      return {
        path: next,
        message:
          "This property is reserved or outside the supported static subset.",
      };
    }
    if (urlProps.has(lower) && typeof val === "string") {
      const scheme = val
        .replace(/[\u0000-\u0020\u007f]/g, "")
        .match(/^([a-z][a-z0-9+.-]*):/i)?.[1];
      if (
        scheme &&
        !["http", "https", "mailto", "tel"].includes(scheme.toLowerCase())
      ) {
        return {
          path: next,
          message: "Unsupported URL scheme for a static property.",
        };
      }
    }
    const nested = propsIssue(val, next);
    if (nested) return nested;
  }
}

export function parseMockup(text: string): Mockup {
  function invalid(...diagnostics: SpecDiagnostic[]): never {
    throw new SpecError(
      "SPEC_STRUCTURE",
      "Invalid mockup document.",
      diagnostics,
    );
  }
  if (Buffer.byteLength(text, "utf8") > mockupLimits.bytes) {
    invalid({
      path: "/",
      message: `Document exceeds ${mockupLimits.bytes} bytes.`,
    });
  }
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    invalid({ path: "/", message: `Malformed JSON: ${String(error)}` });
  }
  const unsafe = unsafeJson(document, mockupLimits.jsonDepth);
  if (unsafe) invalid(unsafe);
  const version =
    document && typeof document === "object" && "schemaVersion" in document
      ? document.schemaVersion
      : undefined;
  if (version !== 1 && version !== 2)
    invalid({
      path: "/schemaVersion",
      message:
        "Use schemaVersion 1 for static documents or 2 for interactive documents.",
    });
  const validate = version === 2 ? interactiveValidation : staticValidation;
  if (!validate(document))
    invalid(...(validate.errors ?? []).slice(0, 30).map(schemaDiagnostic));

  const screens = new Set<string>();
  for (const [index, screen] of document.screens.entries()) {
    if (screens.has(screen.id))
      invalid({
        path: `/screens/${index}/id`,
        message: `Duplicate screen ID "${screen.id}".`,
      });
    screens.add(screen.id);
  }
  const nodes = new Map<string, string>();
  for (const { node, path, depth } of mockupNodes(document)) {
    const issue = (key: string, message: string) =>
      invalid({
        path: at(path, key),
        nodeId: node.id,
        component: node.component,
        message,
      });
    if (depth > mockupLimits.nodeDepth)
      issue("id", `Component depth exceeds ${mockupLimits.nodeDepth}.`);
    if (nodes.size >= mockupLimits.nodes)
      issue("id", `Document exceeds ${mockupLimits.nodes} component nodes.`);
    const previous = nodes.get(node.id);
    if (previous)
      issue(
        "id",
        `Duplicate node ID "${node.id}", first declared at ${previous}.`,
      );
    nodes.set(node.id, at(path, "id"));
    const unsafeProp = propsIssue(node.props ?? {}, at(path, "props"), true);
    if (unsafeProp)
      invalid({ ...unsafeProp, nodeId: node.id, component: node.component });
    for (const property of Object.keys(node.elements ?? {})) {
      if (Object.hasOwn(node.props ?? {}, property)) {
        invalid({
          path: at(at(path, "elements"), property),
          nodeId: node.id,
          component: node.component,
          message: "Property is already present in props.",
        });
      }
      if (
        reserved.has(property.toLowerCase()) ||
        /^on[a-z]/i.test(property) ||
        property === "component"
      ) {
        invalid({
          path: at(at(path, "elements"), property),
          nodeId: node.id,
          component: node.component,
          message: "Reserved element property.",
        });
      }
    }
  }
  return document;
}

export function validateRegistry(document: Mockup): SpecDiagnostic[] {
  const diagnostics: SpecDiagnostic[] = [];
  const warnings: SpecDiagnostic[] = [];
  for (const { node, path, parent } of mockupNodes(document)) {
    const entry = componentEntry(node.component);
    const add = (location: string, message: string, list = diagnostics) =>
      list.push({
        path: location,
        message,
        nodeId: node.id,
        component: node.component,
      });
    if (!entry) {
      add(at(path, "component"), "Component is not registered.");
      continue;
    }
    if (
      entry.support === "deferred" &&
      !(
        document.schemaVersion === 2 &&
        node.component === "TablePagination" &&
        node.events?.onPageChange
      )
    ) {
      add(at(path, "component"), entry.limitation!);
      continue;
    }
    if (
      entry.allowedParents &&
      (!parent ||
        !entry.allowedParents.includes(parent.component) ||
        !parent.children?.includes(node))
    ) {
      add(path, `Expected direct child of ${entry.allowedParents.join(", ")}.`);
    }
    const children = node.children ?? [];
    if (entry.children === "none" && children.length) {
      add(
        at(path, "children"),
        "This component does not support children in static mockups.",
      );
    } else if (
      entry.children === "single-element" &&
      (children.length !== 1 || typeof children[0] === "string")
    ) {
      add(at(path, "children"), "Expected exactly one component child.");
    } else if (entry.children === "elements") {
      for (const [index, child] of children.entries()) {
        if (
          typeof child === "string" ||
          (entry.allowedChildren &&
            !entry.allowedChildren.includes(child.component))
        ) {
          add(
            at(at(path, "children"), index),
            `Expected ${entry.allowedChildren?.join(" or ") ?? "a component"} child.`,
          );
        }
      }
    }
    for (const property of Object.keys(node.elements ?? {})) {
      if (!entry.elementProps.includes(property))
        add(
          at(at(path, "elements"), property),
          "This element-valued property is not registered for the component.",
        );
    }
    if (
      entry.requiredElementProp &&
      !node.elements?.[entry.requiredElementProp]
    ) {
      add(
        at(at(path, "elements"), entry.requiredElementProp),
        "Supply this required property as a component element.",
      );
    }
    if (entry.category === "table" && node.props?.component !== undefined) {
      add(
        at(at(path, "props"), "component"),
        "Table components use their native semantic elements.",
      );
    }
    if (node.props?.native === true && node.component === "Select") {
      add(
        at(at(path, "props"), "native"),
        "Native Select options are deferred.",
      );
    }
    if (node.props?.autoHideDuration != null && node.component === "Snackbar") {
      add(
        at(at(path, "props"), "autoHideDuration"),
        "Timed dismissal is deferred.",
      );
    }
    if (
      node.component === "IconButton" &&
      !node.props?.["aria-label"] &&
      !node.props?.["aria-labelledby"]
    ) {
      add(
        at(path, "props"),
        "Consider an accessible name for the icon button.",
        warnings,
      );
    }
  }
  if (diagnostics.length)
    throw new SpecError(
      "SPEC_REGISTRY",
      "Mockup violates the static component registry.",
      diagnostics,
    );
  validateInteractions(document);
  return warnings;
}
