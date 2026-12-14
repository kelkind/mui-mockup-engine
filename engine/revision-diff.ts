import { orderedJson } from "./revision-json.ts";
import { type Mockup, type MockupNode } from "./mockup.ts";
import {
  locateNodes,
  type LocatedNode,
  type OperationResult,
} from "./revision-patch.ts";

const same = (a: unknown, b: unknown) => orderedJson(a) === orderedJson(b);
const ids = (values: Iterable<string>) => [...new Set(values)].sort();

function attachment(location: LocatedNode) {
  if (location.placement === "root") return ["root", location.screen.id];
  if (location.placement === "element")
    return ["element", location.parent.id, location.property];
  return ["child", location.parent.id];
}

function children(node: MockupNode) {
  return (node.children ?? []).flatMap((child) =>
    typeof child === "string" ? [] : [child.id],
  );
}

function local(node: MockupNode) {
  return {
    component: node.component,
    props: node.props,
    bindings: node.bindings,
    events: node.events,
    visibleWhen: node.visibleWhen,
    children: node.children?.map((child) =>
      typeof child === "string" ? ["text", child] : ["node", child.id],
    ),
    elements:
      node.elements &&
      Object.entries(node.elements).map(([key, element]) => [key, element.id]),
  };
}

export function analyzeRevision(
  before: Mockup,
  after: Mockup,
  trace?: {
    operations: OperationResult[];
    moved: ReadonlySet<string>;
    replaced: ReadonlySet<string>;
  },
) {
  const previous = locateNodes(before);
  const next = locateNodes(after);
  const shared = [...previous.keys()].filter((id) => next.has(id));
  const addedNodeIds = ids([...next.keys()].filter((id) => !previous.has(id)));
  const removedNodeIds = ids(
    [...previous.keys()].filter((id) => !next.has(id)),
  );
  const modifiedNodeIds = ids(
    shared.filter(
      (id) => !same(local(previous.get(id)!.node), local(next.get(id)!.node)),
    ),
  );
  const replacedNodeIds = ids(
    shared.filter(
      (id) =>
        previous.get(id)!.node.component !== next.get(id)!.node.component ||
        (trace?.replaced.has(id) &&
          !same(previous.get(id)!.node, next.get(id)!.node)),
    ),
  );

  const moveCandidates = new Set<string>();
  const relative = new Map<
    string,
    { old: Map<string, number>; current: Map<string, number> }
  >();
  for (const id of shared) {
    const old = previous.get(id)!;
    const current = next.get(id)!;
    if (!same(attachment(old), attachment(current))) {
      moveCandidates.add(id);
      continue;
    }
    if (
      old.placement !== "child" ||
      current.placement !== "child" ||
      (trace && !trace.moved.has(id))
    )
      continue;
    let pairs = relative.get(old.parent.id);
    if (!pairs) {
      const a = children(old.parent).filter((id) =>
        children(current.parent).includes(id),
      );
      const b = children(current.parent).filter((id) => a.includes(id));
      pairs = {
        old: new Map(a.map((id, index) => [id, index])),
        current: new Map(b.map((id, index) => [id, index])),
      };
      relative.set(old.parent.id, pairs);
    }
    if (pairs.old.get(id) !== pairs.current.get(id)) moveCandidates.add(id);
  }
  const movedNodeIds = ids(moveCandidates);
  const changed = new Set([
    ...addedNodeIds,
    ...removedNodeIds,
    ...modifiedNodeIds,
    ...replacedNodeIds,
    ...movedNodeIds,
  ]);
  const directlyTargetedNodeIds = ids(
    trace?.operations.flatMap(({ nodeIds }) => nodeIds) ?? [],
  );
  const directlyModifiedNodeIds = directlyTargetedNodeIds.filter((id) =>
    changed.has(id),
  );
  const indirect = new Set(changed);
  const structural = new Set([
    ...addedNodeIds,
    ...removedNodeIds,
    ...replacedNodeIds,
    ...movedNodeIds,
  ]);
  for (const map of [previous, next]) {
    for (const [id, location] of map) {
      if (structural.has(id) || changed.has(id)) {
        let parent = location.parent;
        while (parent) {
          indirect.add(parent.id);
          parent = map.get(parent.id)?.parent;
        }
      }
      let ancestor = location.parent;
      while (ancestor) {
        if (structural.has(ancestor.id)) {
          indirect.add(id);
          break;
        }
        ancestor = map.get(ancestor.id)?.parent;
      }
    }
  }
  for (const id of directlyTargetedNodeIds) indirect.delete(id);
  const previousScreens = new Map(
    before.screens.map((screen) => [screen.id, screen]),
  );
  const nextScreens = new Map(
    after.screens.map((screen) => [screen.id, screen]),
  );
  const addedScreenIds = ids(
    [...nextScreens.keys()].filter((id) => !previousScreens.has(id)),
  );
  const removedScreenIds = ids(
    [...previousScreens.keys()].filter((id) => !nextScreens.has(id)),
  );
  const modifiedScreenMetadata = after.screens.flatMap((screen) => {
    const old = previousScreens.get(screen.id);
    if (!old) return [];
    const fields = ["name", "viewport"].filter(
      (key) =>
        !same(
          old[key as "name" | "viewport"],
          screen[key as "name" | "viewport"],
        ),
    );
    return fields.length ? [{ screenId: screen.id, fields }] : [];
  });
  const unchangedScreenIds = ids(
    after.screens
      .filter((screen) => same(previousScreens.get(screen.id), screen))
      .map(({ id }) => id),
  );
  const affectedScreenIds = ids([
    ...removedScreenIds,
    ...after.screens
      .filter(({ id }) => !unchangedScreenIds.includes(id))
      .map(({ id }) => id),
  ]);
  const renderCandidates = ids(
    after.screens
      .filter((screen) => {
        const old = previousScreens.get(screen.id);
        return (
          !old ||
          !same(old.viewport, screen.viewport) ||
          !same(old.root, screen.root) ||
          !same(old.state, screen.state)
        );
      })
      .map(({ id }) => id),
  );
  function changedIds<T extends { id: string }>(
    old: T[] = [],
    current: T[] = [],
  ) {
    const previous = new Map(old.map((item) => [item.id, item]));
    const next = new Map(current.map((item) => [item.id, item]));
    return ids(
      [...previous.keys(), ...next.keys()].filter(
        (id) => !same(previous.get(id), next.get(id)),
      ),
    );
  }
  const interactiveScreenChanges = ids([
    ...previousScreens.keys(),
    ...nextScreens.keys(),
  ]).flatMap((screenId) => {
    const old = previousScreens.get(screenId);
    const current = nextScreens.get(screenId);
    const stateIds = changedIds(old?.state, current?.state);
    const scenarioIds = changedIds(old?.scenarios, current?.scenarios);
    return stateIds.length || scenarioIds.length
      ? [{ screenId, stateIds, scenarioIds }]
      : [];
  });
  const interactiveNodeChanges = ids([
    ...previous.keys(),
    ...next.keys(),
  ]).flatMap((nodeId) => {
    const old = previous.get(nodeId)?.node;
    const current = next.get(nodeId)?.node;
    const fields = (["bindings", "events", "visibleWhen"] as const).filter(
      (key) => !same(old?.[key], current?.[key]),
    );
    return fields.length ? [{ nodeId, fields }] : [];
  });
  const changedDocument = !same(before, after);
  return {
    changed: changedDocument,
    schemaVersionChanged: before.schemaVersion !== after.schemaVersion,
    interactiveScreenChanges,
    interactiveNodeChanges,
    documentNameChanged: before.name !== after.name,
    screenOrderChanged: !same(
      before.screens.map(({ id }) => id).filter((id) => nextScreens.has(id)),
      after.screens.map(({ id }) => id).filter((id) => previousScreens.has(id)),
    ),
    directlyTargetedNodeIds,
    directlyModifiedNodeIds,
    indirectlyAffectedNodeIds: ids(indirect),
    modifiedNodeIds,
    addedNodeIds,
    removedNodeIds,
    movedNodeIds,
    replacedNodeIds,
    addedScreenIds,
    removedScreenIds,
    modifiedScreenMetadata,
    affectedScreenIds,
    unchangedScreenIds,
    artifacts: {
      generation: changedDocument
        ? ("stale-after-commit" as const)
        : ("unchanged" as const),
      renderCandidates,
      reuseCandidates: ids(
        after.screens
          .map(({ id }) => id)
          .filter((id) => !renderCandidates.includes(id)),
      ),
      removedScreenIds,
    },
  };
}

export type RevisionChanges = ReturnType<typeof analyzeRevision>;
