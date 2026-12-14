import { CommandError } from "./npm.ts";
import {
  locateNodes,
  specIdPattern,
  type LocatedNode,
} from "./revision-patch.ts";
import { readRevisionState } from "./revision-store.ts";
import {
  createInitialRevision,
  validateCandidate,
  type ReadRevisionPins,
} from "./revisions.ts";
import { readDocument } from "./spec-document.ts";

type SpecOperation =
  | { action: "inspect"; screen?: string; node?: string }
  | { action: "outline" }
  | { action: "validate" | "create"; file: string };

export async function readAcceptedSpecification(workspace: string) {
  return (await readRevisionState(workspace)).accepted;
}

export async function manageSpecification(
  workspace: string,
  readPins: ReadRevisionPins,
  operation: SpecOperation,
) {
  if (operation.action === "create")
    return createInitialRevision(workspace, readPins, operation.file);
  if (operation.action === "validate") {
    const { document } = await readDocument(operation.file);
    const warnings = await validateCandidate(
      workspace,
      await readPins(),
      document,
    );
    return { status: "valid", documentId: document.id, warnings };
  }
  if (operation.action !== "inspect" && operation.action !== "outline")
    throw new CommandError("USAGE", "Unknown specification command.");
  const { accepted, record } = await readRevisionState(workspace);
  if (!accepted) return { status: "missing", document: null };
  const document = accepted.document;
  const revisionId = record?.id ?? null;
  if (
    operation.action === "inspect" &&
    operation.screen === undefined &&
    operation.node === undefined
  ) {
    return { status: "accepted", document, revisionId };
  }
  if (operation.action === "inspect" && operation.screen !== undefined) {
    const id = operation.screen;
    const screen =
      specIdPattern.test(id) &&
      document.screens.find((screen) => screen.id === id);
    if (!screen)
      throw new CommandError(
        "SPEC_SCREEN",
        `Unknown or invalid screen ID "${id}".`,
      );
    return { status: "accepted", revisionId, screen };
  }
  const nodes = locateNodes(document);
  const location = ({ screen, parent, path, ...entry }: LocatedNode) => ({
    screenId: screen.id,
    parentId: parent?.id ?? null,
    path,
    placement: entry.placement,
    childIndex: entry.placement === "child" ? entry.index : undefined,
    elementProperty: entry.placement === "element" ? entry.property : undefined,
  });
  if (operation.action === "inspect" && operation.node !== undefined) {
    const id = operation.node;
    const found = specIdPattern.test(id) && nodes.get(id);
    if (!found)
      throw new CommandError(
        "SPEC_NODE",
        `Unknown or invalid node ID "${id}".`,
      );
    const group =
      found.placement === "child"
        ? (found.parent.children ?? []).flatMap((child) =>
            typeof child === "string" ? [] : [child.id],
          )
        : found.placement === "element"
          ? Object.values(found.parent.elements ?? {}).map(({ id }) => id)
          : [id];
    const index = group.indexOf(id);
    const start = Math.max(0, Math.min(index - 12, group.length - 25));
    return {
      status: "accepted",
      revisionId,
      node: found.node,
      location: location(found),
      siblingIds: group
        .slice(start, start + 25)
        .filter((sibling) => sibling !== id),
      siblingCount: group.length - 1,
      previousSiblingId: group[index - 1] ?? null,
      nextSiblingId: group[index + 1] ?? null,
    };
  }
  return {
    status: "accepted",
    revisionId,
    document: { id: document.id, name: document.name },
    screens: document.screens.map(({ id, name, viewport, root }) => ({
      id,
      name,
      viewport,
      rootId: root.id,
    })),
    nodes: [...nodes.values()].map((entry) => ({
      id: entry.node.id,
      component: entry.node.component,
      ...location(entry),
    })),
  };
}
