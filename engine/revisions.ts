import { join } from "node:path";
import { hash } from "./generation-manifest.ts";
import {
  parseMockup,
  SpecError,
  validateRegistry,
  type Mockup,
  type SpecDiagnostic,
} from "./mockup.ts";
import { validateMockupTypes } from "./mockup-types.ts";
import { CommandError } from "./npm.ts";
import { analyzeRevision } from "./revision-diff.ts";
import { orderedJson } from "./revision-json.ts";
import {
  applyRevisionPatch,
  locateNodes,
  parseRevisionPatch,
  patchBytes,
  revisionIdPattern,
  type OperationResult,
} from "./revision-patch.ts";
import {
  makeRevision,
  publishRevision,
  readRevisionState,
  recoverRevision,
  revisionHistory,
  withRevisionWriter,
  type RevisionInputs,
  type RevisionRecord,
  type RevisionState,
} from "./revision-store.ts";
import type { Dependencies } from "./resolution.ts";
import {
  boundedJsonText,
  readDocument,
  type StoredDocument,
} from "./spec-document.ts";
import { readRegular, stat } from "./workspace-files.ts";
import { readWorkspacePins } from "./workspace-pins.ts";

export type ReadRevisionPins = () => Promise<Dependencies>;
type RevisionCommand =
  | { action: "init" | "history" | "recover" | "undo" }
  | { action: "preview" | "apply"; file: string }
  | { action: "inspect" | "restore"; id: string }
  | { action: "diff"; from: string; to: string };

async function inputs(workspace: string, readPins: ReadRevisionPins) {
  for (const marker of [
    ".theme-write",
    ".render-setup",
    ".workspace-restore",
  ]) {
    if (await stat(join(workspace, marker)))
      throw new CommandError(
        "REVISION_INPUTS",
        "Finish pending theme or dependency writes before validating a revision.",
      );
  }
  const dependencies = await readPins();
  const { manifest, lock } = await readWorkspacePins(workspace, dependencies);
  const themePath = join(workspace, "theme.json");
  const identity: RevisionInputs = {
    theme: (await stat(themePath)) ? hash(await readRegular(themePath)) : null,
    packageManifest: hash(manifest),
    lockfile: hash(lock),
  };
  return { identity, dependencies };
}

export async function validateCandidate(
  workspace: string,
  dependencies: Dependencies,
  document: Mockup,
) {
  const warnings = validateRegistry(document);
  await validateMockupTypes(workspace, dependencies, document);
  return warnings;
}

function verifyBase(state: RevisionState, base: string) {
  if (!state.record)
    throw new CommandError(
      "REVISION_UNINITIALIZED",
      "Run revision init to adopt the existing accepted specification first.",
    );
  if (state.record.id !== base)
    throw new CommandError(
      "REVISION_STALE",
      "Patch base does not match the accepted revision. Inspect the current design and prepare a new patch.",
      JSON.stringify({ expected: state.record.id, actual: base }),
    );
}

function requireAccepted(state: RevisionState): StoredDocument {
  if (!state.accepted)
    throw new CommandError(
      "SPEC_MISSING",
      "Create an initial specification with spec create first.",
    );
  return state.accepted;
}

async function confirmState(
  workspace: string,
  readPins: ReadRevisionPins,
  writing: boolean,
  initial: RevisionInputs,
  expected: { id: string | null; hash: string | null },
) {
  const current = await readRevisionState(workspace, writing);
  const actual = {
    id: current.record?.id ?? null,
    hash: current.accepted ? hash(current.accepted.text) : null,
  };
  const verified = await inputs(workspace, readPins);
  if (
    actual.id !== expected.id ||
    actual.hash !== expected.hash ||
    JSON.stringify(verified.identity) !== JSON.stringify(initial)
  ) {
    throw new CommandError(
      "REVISION_CHANGED",
      "Accepted specification, revision head, theme, or dependency inputs changed during validation.",
      JSON.stringify({ expected, actual }),
    );
  }
}

function expectedState(state: RevisionState) {
  return {
    id: state.record?.id ?? null,
    hash: state.accepted ? hash(state.accepted.text) : null,
  };
}

export async function createInitialRevision(
  workspace: string,
  readPins: ReadRevisionPins,
  file: string,
) {
  return withRevisionWriter(workspace, async (writer) => {
    const before = await readRevisionState(workspace, true);
    if (before.accepted)
      throw new CommandError(
        "SPEC_EXISTS",
        "Workspace already has an accepted specification. Initial creation cannot replace it.",
      );
    const { text, document } = await readDocument(file);
    const current = await inputs(workspace, readPins);
    const warnings = await validateCandidate(
      workspace,
      current.dependencies,
      document,
    );
    const record = makeRevision({
      sequence: 1,
      parentId: null,
      specificationHash: hash(text),
      kind: "initial",
      description: "Initial specification",
      patchHash: null,
      restoredFrom: null,
      changes: null,
      validation: { inputs: current.identity, warnings },
    });
    await publishRevision(
      workspace,
      writer,
      before,
      record,
      text,
      undefined,
      (committed) =>
        confirmState(
          workspace,
          readPins,
          true,
          current.identity,
          committed
            ? { id: record.id, hash: record.specificationHash }
            : expectedState(before),
        ),
    );
    return {
      status: "created",
      documentId: document.id,
      revisionId: record.id,
      warnings,
    };
  });
}

function correlate(
  error: unknown,
  candidate: Mockup,
  operations: OperationResult[],
): never {
  if (!(error instanceof SpecError)) throw error;
  const nodes = locateNodes(candidate);
  throw new SpecError(
    error.code,
    error.message,
    error.diagnostics.map((diagnostic) => {
      const index = diagnostic.path.match(/^\/screens\/(\d+)/)?.[1];
      const screenId =
        index === undefined
          ? diagnostic.screenId
          : candidate.screens[Number(index)]?.id;
      const location = diagnostic.nodeId
        ? nodes.get(diagnostic.nodeId)
        : [...nodes.values()]
            .filter(
              ({ path }) =>
                diagnostic.path === path ||
                diagnostic.path.startsWith(path + "/"),
            )
            .sort((a, b) => b.depth - a.depth)[0];
      const ancestors = new Set<string>();
      let ancestor = location;
      while (ancestor) {
        ancestors.add(ancestor.node.id);
        ancestor = ancestor.parent ? nodes.get(ancestor.parent.id) : undefined;
      }
      const matched = operations.filter(
        (operation) =>
          operation.status === "changed" &&
          (operation.nodeIds.some((id) => ancestors.has(id)) ||
            (screenId &&
              operation.screenIds.includes(screenId) &&
              !operation.nodeIds.length)),
      );
      return {
        ...diagnostic,
        screenId,
        operationIndexes: matched.map(({ index }) => index),
      };
    }),
  );
}

export async function manageRevision(
  workspace: string,
  readPins: ReadRevisionPins,
  command: RevisionCommand,
) {
  if (command.action === "recover") return recoverRevision(workspace);

  if (
    command.action === "history" ||
    command.action === "inspect" ||
    command.action === "diff"
  ) {
    const state = await readRevisionState(workspace);
    const history = await revisionHistory(workspace, state);
    const find = (id: string) => {
      if (!revisionIdPattern.test(id))
        throw new CommandError(
          "REVISION_ID",
          "Expected a lowercase SHA-256 revision ID.",
        );
      const entry = history.find(({ record }) => record.id === id);
      if (!entry)
        throw new CommandError(
          "REVISION_NOT_FOUND",
          `Revision "${id}" is not in the accepted history.`,
        );
      return entry;
    };
    if (command.action === "diff") {
      return {
        from: command.from,
        to: command.to,
        changes: analyzeRevision(
          find(command.from).snapshot.document,
          find(command.to).snapshot.document,
        ),
      };
    }
    if (command.action === "inspect") {
      const { record, snapshot, patch } = find(command.id);
      return {
        revision: record,
        document: snapshot.document,
        patch: patch ?? null,
      };
    }
    return {
      status: state.record
        ? "initialized"
        : state.accepted
          ? "uninitialized"
          : "missing",
      revisionId: state.record?.id ?? null,
      revisions: history.map(({ record }) => ({
        id: record.id,
        sequence: record.sequence,
        parentId: record.parentId,
        kind: record.kind,
        description: record.description,
        specificationHash: record.specificationHash,
        restoredFrom: record.restoredFrom,
        affectedScreenIds: record.changes?.affectedScreenIds ?? [],
      })),
    };
  }

  if (command.action === "preview") {
    const before = await readRevisionState(workspace);
    const text = await boundedJsonText(
      command.file,
      patchBytes,
      "REVISION_PATCH",
    );
    const patch = parseRevisionPatch(text);
    verifyBase(before, patch.baseRevision);
    const accepted = requireAccepted(before);
    const current = await inputs(workspace, readPins);
    const result = applyRevisionPatch(accepted.document, patch);
    const changes = analyzeRevision(
      accepted.document,
      result.candidate,
      result,
    );
    let warnings: SpecDiagnostic[];
    try {
      warnings = await validateCandidate(
        workspace,
        current.dependencies,
        parseMockup(orderedJson(result.candidate, true) + "\n"),
      );
    } catch (error) {
      correlate(error, result.candidate, result.operations);
    }
    await confirmState(
      workspace,
      readPins,
      false,
      current.identity,
      expectedState(before),
    );
    return {
      status: changes.changed ? "preview" : "no-change",
      revisionId: before.record!.id,
      changes,
      operations: result.operations,
      warnings,
    };
  }

  return withRevisionWriter(workspace, async (writer) => {
    const before = await readRevisionState(workspace, true);
    const accepted = requireAccepted(before);
    const history = await revisionHistory(workspace, before);

    if (command.action === "init" && before.record) {
      return { status: "already-initialized", revisionId: before.record.id };
    }
    let text: string;
    let description: string;
    let kind: RevisionRecord["kind"];
    let patchText: string | undefined;
    let restoredFrom: string | null = null;
    let trace: ReturnType<typeof applyRevisionPatch> | undefined;
    let document: Mockup;

    if (command.action === "init") {
      text = accepted.text;
      document = accepted.document;
      description = "Adopt existing accepted specification";
      kind = "initial";
    } else if (command.action === "apply") {
      patchText = await boundedJsonText(
        command.file,
        patchBytes,
        "REVISION_PATCH",
      );
      const patch = parseRevisionPatch(patchText);
      verifyBase(before, patch.baseRevision);
      trace = applyRevisionPatch(accepted.document, patch);
      document = trace.candidate;
      text = orderedJson(document, true) + "\n";
      description = patch.description;
      kind = "patch";
    } else if (command.action === "restore" || command.action === "undo") {
      if (!before.record)
        throw new CommandError(
          "REVISION_UNINITIALIZED",
          "Run revision init before restoring a snapshot.",
        );
      const id =
        command.action === "restore" ? command.id : before.record.parentId;
      if (!id || !revisionIdPattern.test(id))
        throw new CommandError(
          "REVISION_ID",
          "A valid historical revision ID is required.",
        );
      const entry = history.find(({ record }) => record.id === id);
      if (!entry)
        throw new CommandError(
          "REVISION_NOT_FOUND",
          `Revision "${id}" is not in the accepted history.`,
        );
      text = entry.snapshot.text;
      document = entry.snapshot.document;
      restoredFrom = id;
      description = `Restore revision ${id}`;
      kind = "restore";
    } else throw new CommandError("USAGE", "Unknown revision action.");

    const current = await inputs(workspace, readPins);
    let warnings: SpecDiagnostic[];
    try {
      warnings = await validateCandidate(
        workspace,
        current.dependencies,
        parseMockup(text),
      );
    } catch (error) {
      correlate(error, document, trace?.operations ?? []);
    }
    const changes = analyzeRevision(accepted.document, document, trace);
    if (kind === "patch" && !changes.changed) {
      await confirmState(
        workspace,
        readPins,
        true,
        current.identity,
        expectedState(before),
      );
      return {
        status: "no-change",
        revisionId: before.record!.id,
        changes,
        operations: trace?.operations,
        warnings,
      };
    }

    const specificationHash = hash(text);
    // Restoring semantically equivalent JSON can still restore different bytes.
    changes.artifacts.generation =
      specificationHash === hash(accepted.text)
        ? "unchanged"
        : "stale-after-commit";
    const record = makeRevision({
      sequence: (before.record?.sequence ?? 0) + 1,
      parentId: before.record?.id ?? null,
      specificationHash,
      kind,
      description,
      patchHash: patchText === undefined ? null : hash(patchText),
      restoredFrom,
      changes: kind === "initial" ? null : changes,
      validation: { inputs: current.identity, warnings },
    });
    await publishRevision(
      workspace,
      writer,
      before,
      record,
      text,
      patchText,
      (committed) =>
        confirmState(
          workspace,
          readPins,
          true,
          current.identity,
          committed
            ? { id: record.id, hash: record.specificationHash }
            : expectedState(before),
        ),
    );
    return {
      status:
        kind === "initial"
          ? "initialized"
          : kind === "restore"
            ? "restored"
            : "applied",
      revisionId: record.id,
      parentId: record.parentId,
      restoredFrom,
      changes,
      operations: trace?.operations,
      warnings,
    };
  });
}
