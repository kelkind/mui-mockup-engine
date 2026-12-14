import { Ajv } from "ajv";
import schema from "../schemas/revision-patch.v1.json" with { type: "json" };
import interactiveSchema from "../schemas/mockup.v2.json" with { type: "json" };
import type {
  Action,
  Binding,
  EventName,
  Scenario,
  StateDefinition,
  VisibilityCondition,
} from "./interaction-types.ts";
import mockupSchema from "../schemas/mockup.v1.json" with { type: "json" };
import {
  at,
  schemaDiagnostic,
  unsafeJson,
  type JsonObject,
  type JsonValue,
} from "./json-validation.ts";
import { orderedJson } from "./revision-json.ts";
import {
  mockupNodes,
  SpecError,
  type Mockup,
  type MockupNode,
  type NodeLocation,
} from "./mockup.ts";

type Screen = Mockup["screens"][number];
type Position =
  | { placement: "first" | "last" }
  | { placement: "before" | "after"; siblingId: string };
export type RevisionOperation =
  | { op: "setProp"; nodeId: string; path: string[]; value: JsonValue }
  | { op: "unsetProp"; nodeId: string; path: string[] }
  | { op: "insertNode"; parentId: string; position: Position; node: MockupNode }
  | { op: "removeNode"; nodeId: string }
  | { op: "moveNode"; nodeId: string; parentId: string; position: Position }
  | { op: "replaceNode"; nodeId: string; node: MockupNode }
  | { op: "setText"; nodeId: string; index: number; text: string }
  | {
      op: "setElement";
      nodeId: string;
      property: string;
      node: MockupNode;
      replace?: true;
    }
  | { op: "unsetElement"; nodeId: string; property: string }
  | { op: "addScreen"; screen: Screen }
  | { op: "removeScreen"; screenId: string }
  | {
      op: "updateScreen";
      screenId: string;
      changes: Partial<Pick<Screen, "name" | "viewport">>;
    }
  | { op: "updateDocument"; changes: { name: string } }
  | { op: "enableInteractions" }
  | { op: "setStateDefinition"; screenId: string; state: StateDefinition }
  | { op: "removeStateDefinition"; screenId: string; stateId: string }
  | { op: "setBinding"; nodeId: string; property: string; binding: Binding }
  | { op: "unsetBinding"; nodeId: string; property: string }
  | { op: "setEvent"; nodeId: string; event: EventName; actions: Action[] }
  | { op: "unsetEvent"; nodeId: string; event: EventName }
  | { op: "setScenario"; screenId: string; scenario: Scenario }
  | { op: "removeScenario"; screenId: string; scenarioId: string }
  | {
      op: "setVisibility";
      nodeId: string;
      condition: VisibilityCondition | null;
    };

export interface RevisionPatch {
  schemaVersion: 1;
  baseRevision: string;
  description: string;
  operations: RevisionOperation[];
}

export const patchBytes = 256 * 1024;
export const revisionIdPattern = /^[a-f0-9]{64}(?![\s\S])/;
export const specIdPattern = /^[a-z][a-z0-9-]{0,63}(?![\s\S])/;
const ajv = new Ajv({
  allErrors: true,
  ownProperties: true,
  allowUnionTypes: true,
  strictTuples: false,
});
ajv.addSchema(mockupSchema);
ajv.addSchema(interactiveSchema);
const operationNames = schema.properties.operations.items.oneOf.map(
  (branch) => branch.properties.op.const,
);
const interactiveOperations = new Set(
  operationNames.slice(operationNames.indexOf("setStateDefinition")),
);
const validate = ajv.compile<RevisionPatch>(schema);
const forbidden = new Set(["__proto__", "prototype", "constructor"]);

export function parseRevisionPatch(text: string): RevisionPatch {
  const invalid = (message: string): never => {
    throw new SpecError("REVISION_PATCH", "Invalid revision patch.", [
      { path: "/", message },
    ]);
  };
  if (Buffer.byteLength(text) > patchBytes)
    invalid(`Patch exceeds ${patchBytes} bytes.`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    invalid("Expected valid JSON.");
  }
  const unsafe = unsafeJson(value, 80);
  if (unsafe)
    throw new SpecError("REVISION_PATCH", "Unsafe revision patch.", [unsafe]);
  if (!validate(value)) {
    const errors = validate.errors ?? [];
    // Report the selected operation branch instead of the errors from every other branch.
    const raw =
      typeof value === "object" &&
      value !== null &&
      "operations" in value &&
      Array.isArray(value.operations)
        ? value.operations
        : [];
    const diagnostics = errors.flatMap((error) => {
      const index = error.instancePath.match(/^\/operations\/(\d+)/)?.[1];
      if (index === undefined) return [schemaDiagnostic(error)];
      const op = raw[Number(index)]?.op;
      const branch = operationNames.indexOf(op);
      if (branch < 0)
        return error.keyword === "oneOf" &&
          error.instancePath === `/operations/${index}`
          ? [
              {
                path: `/operations/${index}/op`,
                message: "Unsupported or missing operation.",
              },
            ]
          : [];
      if (
        /^#\/properties\/operations\/items\/oneOf\//.test(error.schemaPath) &&
        !error.schemaPath.startsWith(
          `#/properties/operations/items/oneOf/${branch}/`,
        )
      )
        return [];
      if (
        error.keyword === "oneOf" &&
        error.instancePath === `/operations/${index}`
      )
        return [];
      return [
        {
          ...schemaDiagnostic(error),
          operationIndex: Number(index),
          operation: op,
        },
      ];
    });
    throw new SpecError(
      "REVISION_PATCH",
      "Invalid revision patch.",
      diagnostics.length
        ? diagnostics.slice(0, 30)
        : errors.slice(0, 30).map(schemaDiagnostic),
    );
  }
  return value;
}

export type LocatedNode = NodeLocation & { screen: Screen } & (
    | { placement: "root" }
    | { placement: "child"; parent: MockupNode; index: number }
    | { placement: "element"; parent: MockupNode; property: string }
  );

export function locateNodes(document: Mockup): Map<string, LocatedNode> {
  const nodes = new Map<string, LocatedNode>();
  const screens = new Set<string>();
  for (const screen of document.screens) {
    if (screens.has(screen.id))
      throw new Error(`Duplicate screen ID "${screen.id}".`);
    screens.add(screen.id);
  }
  for (const entry of mockupNodes(document)) {
    if (nodes.has(entry.node.id))
      throw new Error(`Duplicate node ID "${entry.node.id}".`);
    if (entry.depth > 80 || nodes.size >= 1500)
      throw new Error("Intermediate tree exceeds safe traversal limits.");
    const screen = document.screens[Number(entry.path.split("/")[2])];
    if (!entry.parent)
      nodes.set(entry.node.id, { ...entry, screen, placement: "root" });
    else {
      const parent = entry.parent;
      const index = parent.children?.indexOf(entry.node) ?? -1;
      if (index >= 0)
        nodes.set(entry.node.id, {
          ...entry,
          screen,
          parent,
          placement: "child",
          index,
        });
      else {
        const property = Object.keys(parent.elements ?? {}).find(
          (key) => parent.elements?.[key] === entry.node,
        );
        if (property === undefined)
          throw new Error("Node attachment could not be located.");
        nodes.set(entry.node.id, {
          ...entry,
          screen,
          parent,
          placement: "element",
          property,
        });
      }
    }
  }
  return nodes;
}

export interface OperationResult {
  index: number;
  op: RevisionOperation["op"];
  status: "changed" | "no-op";
  nodeIds: string[];
  screenIds: string[];
}

function own(object: JsonObject, key: string): JsonValue | undefined {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

function insertionIndex(
  parent: MockupNode,
  position: Position,
  moving?: MockupNode,
): number {
  const children = (parent.children ?? []).filter((child) => child !== moving);
  if (position.placement === "first") return 0;
  if (position.placement === "last") return children.length;
  if (!("siblingId" in position))
    throw new Error("Relative placement requires a sibling ID.");
  const index = children.findIndex(
    (child) => typeof child !== "string" && child.id === position.siblingId,
  );
  if (index < 0)
    throw new Error(
      `Anchor "${position.siblingId}" is not a direct child of "${parent.id}".`,
    );
  return index + Number(position.placement === "after");
}

function upsert<T extends { id: string }>(items: T[], entry: T) {
  const index = items.findIndex(({ id }) => id === entry.id);
  if (index < 0) items.push(structuredClone(entry));
  else items[index] = structuredClone(entry);
}

function removeById<T extends { id: string }>(
  items: T[] | undefined,
  id: string,
) {
  const index = items?.findIndex((item) => item.id === id) ?? -1;
  if (index < 0 || !items)
    throw new Error(`Unknown interactive definition "${id}".`);
  items.splice(index, 1);
}

export function applyRevisionPatch(accepted: Mockup, patch: RevisionPatch) {
  const candidate = structuredClone(accepted);
  const newContainers = new WeakSet<object>();
  const results: OperationResult[] = [];
  const moved = new Set<string>();
  const replaced = new Set<string>();
  let nodes = locateNodes(candidate);

  for (const [index, op] of patch.operations.entries()) {
    const before = orderedJson(candidate);
    const nodeIds = new Set<string>();
    const screenIds = new Set<string>();
    function node(id: string) {
      const located = nodes.get(id);
      if (!located) throw new Error(`Unknown node "${id}".`);
      nodeIds.add(id);
      screenIds.add(located.screen.id);
      return located;
    }
    function screen(id: string) {
      const found = candidate.screens.find((screen) => screen.id === id);
      if (!found) throw new Error(`Unknown screen "${id}".`);
      screenIds.add(id);
      return found;
    }
    function insert(parent: MockupNode, child: MockupNode, index: number) {
      if (!parent.children) {
        parent.children = [];
        newContainers.add(parent.children);
      }
      parent.children.splice(index, 0, child);
    }
    function removeChild(
      location: Extract<LocatedNode, { placement: "child" }>,
    ) {
      const children = location.parent.children!;
      children.splice(location.index, 1);
      if (!children.length && newContainers.has(children))
        delete location.parent.children;
    }

    try {
      if (candidate.schemaVersion !== 2 && interactiveOperations.has(op.op))
        throw new Error(
          "Enable interactions explicitly before editing v2 behavior.",
        );
      switch (op.op) {
        case "enableInteractions":
          if (candidate.schemaVersion !== 1)
            throw new Error(
              "Only v1 specifications can be explicitly migrated to v2.",
            );
          candidate.schemaVersion = 2;
          break;
        case "setStateDefinition":
        case "setScenario": {
          const target = screen(op.screenId);
          if (op.op === "setStateDefinition") {
            if (!target.state) {
              target.state = [];
              newContainers.add(target.state);
            }
            upsert(target.state, op.state);
          } else {
            if (!target.scenarios) {
              target.scenarios = [];
              newContainers.add(target.scenarios);
            }
            upsert(target.scenarios, op.scenario);
          }
          break;
        }
        case "removeStateDefinition":
        case "removeScenario": {
          const target = screen(op.screenId);
          if (op.op === "removeStateDefinition") {
            removeById(target.state, op.stateId);
            if (
              target.state &&
              !target.state.length &&
              newContainers.has(target.state)
            )
              delete target.state;
          } else {
            removeById(target.scenarios, op.scenarioId);
            if (
              target.scenarios &&
              !target.scenarios.length &&
              newContainers.has(target.scenarios)
            )
              delete target.scenarios;
          }
          break;
        }
        case "setBinding":
        case "unsetBinding": {
          const target = node(op.nodeId).node;
          if (forbidden.has(op.property))
            throw new Error("Unsafe binding property.");
          if (op.op === "setBinding") {
            if (!target.bindings) {
              target.bindings = {};
              newContainers.add(target.bindings);
            }
            target.bindings[op.property] = structuredClone(op.binding);
          } else {
            if (
              !target.bindings ||
              !Object.hasOwn(target.bindings, op.property)
            )
              throw new Error("Binding does not exist.");
            delete target.bindings[op.property];
            if (
              !Object.keys(target.bindings).length &&
              newContainers.has(target.bindings)
            )
              delete target.bindings;
          }
          break;
        }
        case "setEvent":
        case "unsetEvent": {
          const target = node(op.nodeId).node;
          if (op.op === "setEvent") {
            if (!target.events) {
              target.events = {};
              newContainers.add(target.events);
            }
            target.events[op.event] = structuredClone(op.actions);
          } else {
            if (!target.events || !Object.hasOwn(target.events, op.event))
              throw new Error("Event does not exist.");
            delete target.events[op.event];
            if (
              !Object.keys(target.events).length &&
              newContainers.has(target.events)
            )
              delete target.events;
          }
          break;
        }
        case "setVisibility": {
          const target = node(op.nodeId).node;
          if (op.condition === null) delete target.visibleWhen;
          else target.visibleWhen = structuredClone(op.condition);
          break;
        }
        case "setProp":
        case "unsetProp": {
          const target = node(op.nodeId).node;
          if (!op.path.length || op.path.some((key) => forbidden.has(key)))
            throw new Error("Unsafe or empty property path.");
          if (!target.props) {
            if (op.op === "unsetProp")
              throw new Error("Property does not exist.");
            target.props = {};
            newContainers.add(target.props);
          }
          let object = target.props;
          for (const part of op.path.slice(0, -1)) {
            const next = own(object, part);
            if (!next || typeof next !== "object" || Array.isArray(next))
              throw new Error(
                `Intermediate property "${part}" must be an existing object. Arrays cannot be traversed.`,
              );
            object = next;
          }
          const key = op.path[op.path.length - 1];
          if (op.op === "setProp") object[key] = structuredClone(op.value);
          else {
            if (!Object.hasOwn(object, key))
              throw new Error(`Property "${key}" does not exist.`);
            delete object[key];
            if (
              object === target.props &&
              !Object.keys(object).length &&
              newContainers.has(object)
            )
              delete target.props;
          }
          break;
        }
        case "insertNode": {
          const parent = node(op.parentId).node;
          nodeIds.add(op.node.id);
          insert(
            parent,
            structuredClone(op.node),
            insertionIndex(parent, op.position),
          );
          break;
        }
        case "removeNode": {
          const target = node(op.nodeId);
          if (target.placement !== "child")
            throw new Error(
              "Use replaceNode for a screen root or unsetElement for an element property.",
            );
          removeChild(target);
          break;
        }
        case "moveNode": {
          const target = node(op.nodeId);
          const parent = nodes.get(op.parentId);
          if (!parent) throw new Error(`Unknown destination "${op.parentId}".`);
          screenIds.add(parent.screen.id);
          if (target.placement !== "child")
            throw new Error("Only child-array nodes can move.");
          if (
            parent.path === target.path ||
            parent.path.startsWith(target.path + "/")
          )
            throw new Error(
              "Cannot move a node into itself or its descendant.",
            );
          const index = insertionIndex(parent.node, op.position, target.node);
          removeChild(target);
          insert(parent.node, target.node, index);
          moved.add(op.nodeId);
          break;
        }
        case "replaceNode": {
          const target = node(op.nodeId);
          if (op.node.id !== target.node.id)
            throw new Error("Replacement must keep the target node ID.");
          const replacement = structuredClone(op.node);
          if (target.placement === "root") target.screen.root = replacement;
          else if (target.placement === "child")
            target.parent.children![target.index] = replacement;
          else target.parent.elements![target.property] = replacement;
          if (orderedJson(target.node) !== orderedJson(replacement))
            replaced.add(op.nodeId);
          break;
        }
        case "setText": {
          const children = node(op.nodeId).node.children;
          if (!children || typeof children[op.index] !== "string")
            throw new Error(
              "Text index must identify an existing literal child.",
            );
          children[op.index] = op.text;
          break;
        }
        case "setElement":
        case "unsetElement": {
          const target = node(op.nodeId).node;
          if (forbidden.has(op.property))
            throw new Error("Unsafe element property.");
          const old =
            target.elements && Object.hasOwn(target.elements, op.property)
              ? target.elements[op.property]
              : undefined;
          if (op.op === "unsetElement") {
            if (!old) throw new Error("Element property does not exist.");
            nodeIds.add(old.id);
            const elements = target.elements!;
            delete elements[op.property];
            if (!Object.keys(elements).length && newContainers.has(elements))
              delete target.elements;
          } else {
            if (Boolean(old) !== Boolean(op.replace))
              throw new Error(
                old
                  ? "Use replace: true to replace an occupied element property."
                  : "No element property exists to replace.",
              );
            if (old && old.id !== op.node.id)
              throw new Error(
                "Element replacement must keep the existing node ID.",
              );
            if (!target.elements) {
              target.elements = {};
              newContainers.add(target.elements);
            }
            target.elements[op.property] = structuredClone(op.node);
            nodeIds.add(op.node.id);
            if (old && orderedJson(old) !== orderedJson(op.node))
              replaced.add(old.id);
          }
          break;
        }
        case "addScreen":
          candidate.screens.push(structuredClone(op.screen));
          screenIds.add(op.screen.id);
          nodeIds.add(op.screen.root.id);
          break;
        case "removeScreen": {
          const target = screen(op.screenId);
          nodeIds.add(target.root.id);
          candidate.screens.splice(candidate.screens.indexOf(target), 1);
          break;
        }
        case "updateScreen": {
          const target = screen(op.screenId);
          if (op.changes.name !== undefined) target.name = op.changes.name;
          if (op.changes.viewport !== undefined)
            target.viewport = structuredClone(op.changes.viewport);
          break;
        }
        case "updateDocument":
          candidate.name = op.changes.name;
          break;
      }
      nodes = locateNodes(candidate);
    } catch (error) {
      throw new SpecError(
        "REVISION_OPERATION",
        `Revision operation ${index + 1} (${op.op}) failed.`,
        [
          {
            path: `/operations/${index}`,
            operationIndex: index,
            operation: op.op,
            nodeId:
              "nodeId" in op
                ? op.nodeId
                : "parentId" in op
                  ? op.parentId
                  : undefined,
            screenId: "screenId" in op ? op.screenId : undefined,
            message: error instanceof Error ? error.message : String(error),
          },
        ],
      );
    }
    results.push({
      index,
      op: op.op,
      status: before === orderedJson(candidate) ? "no-op" : "changed",
      nodeIds: [...nodeIds],
      screenIds: [...screenIds],
    });
  }
  return { candidate, operations: results, moved, replaced };
}
