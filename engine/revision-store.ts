import { link, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hash } from "./generation-manifest.ts";
import { mockupLimits, type SpecDiagnostic } from "./mockup.ts";
import { CommandError } from "./npm.ts";
import { type RevisionChanges } from "./revision-diff.ts";
import { parseRevisionPatch, revisionIdPattern } from "./revision-patch.ts";
import {
  acceptedPath,
  boundedJsonText,
  readDocument,
  type StoredDocument,
} from "./spec-document.ts";
import { jsonObject, readRegular, stat } from "./workspace-files.ts";

export const revisionMarker = ".revision-write";

export interface RevisionInputs {
  theme: string | null;
  packageManifest: string;
  lockfile: string;
}

export interface RevisionRecord {
  schemaVersion: 1;
  id: string;
  sequence: number;
  parentId: string | null;
  specificationHash: string;
  kind: "initial" | "patch" | "restore";
  description: string;
  patchHash: string | null;
  restoredFrom: string | null;
  changes: RevisionChanges | null;
  validation: { inputs: RevisionInputs; warnings: SpecDiagnostic[] };
}

export interface RevisionState {
  accepted?: StoredDocument;
  record?: RevisionRecord;
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const historyDir = (workspace: string) => join(workspace, "revisions");
const headFile = (workspace: string) =>
  join(historyDir(workspace), "head.json");

function validId(id: unknown): id is string {
  return typeof id === "string" && revisionIdPattern.test(id);
}

async function realDirectory(path: string): Promise<boolean> {
  const entry = await stat(path);
  if (entry && !entry.isDirectory())
    throw new CommandError(
      "REVISION_HISTORY",
      `Expected a real directory at ${path}.`,
    );
  return Boolean(entry);
}

export function makeRevision(
  body: Omit<RevisionRecord, "schemaVersion" | "id">,
): RevisionRecord {
  const record = { schemaVersion: 1 as const, ...body };
  return { ...record, id: hash(JSON.stringify(record)) };
}

async function readHead(
  workspace: string,
  allowOrphan = false,
): Promise<string | null> {
  if (!(await realDirectory(historyDir(workspace)))) return null;
  if (!(await stat(headFile(workspace)))) {
    if (!allowOrphan && (await readdir(historyDir(workspace))).length) {
      throw new CommandError(
        "REVISION_HISTORY",
        "Revision history has files but no head pointer. Recover or move them aside.",
      );
    }
    return null;
  }
  const bytes = await readRegular(headFile(workspace));
  const head = jsonObject(bytes, "head.json");
  if (
    head.schemaVersion !== 1 ||
    !validId(head.revisionId) ||
    Object.keys(head).length !== 2
  ) {
    throw new CommandError("REVISION_HISTORY", "Revision head is malformed.");
  }
  return head.revisionId;
}

async function readSnapshot(workspace: string, id: string) {
  if (!validId(id))
    throw new CommandError(
      "REVISION_ID",
      "Expected a lowercase SHA-256 revision ID.",
    );
  const directory = join(historyDir(workspace), id);
  if (!(await realDirectory(directory)))
    throw new CommandError(
      "REVISION_HISTORY",
      `Revision snapshot "${id}" is missing.`,
    );
  const raw = jsonObject(
    await readRegular(join(directory, "record.json")),
    "record.json",
  );
  const { id: storedId, ...body } = raw;
  const invalid = () =>
    new CommandError(
      "REVISION_HISTORY",
      `Revision "${id}" failed its integrity checks.`,
    );
  if (
    storedId !== id ||
    raw.schemaVersion !== 1 ||
    id !== hash(JSON.stringify(body)) ||
    !validId(raw.specificationHash) ||
    typeof raw.description !== "string" ||
    !Number.isInteger(raw.sequence) ||
    !["initial", "patch", "restore"].includes(String(raw.kind)) ||
    !(raw.parentId === null || validId(raw.parentId)) ||
    !(raw.patchHash === null || validId(raw.patchHash)) ||
    !(raw.restoredFrom === null || validId(raw.restoredFrom))
  )
    throw invalid();
  const record = raw as unknown as RevisionRecord;
  if (
    record.sequence < 1 ||
    (record.kind === "initial") !== (record.parentId === null) ||
    (record.kind === "patch") !== (record.patchHash !== null) ||
    (record.kind === "restore") !== (record.restoredFrom !== null)
  )
    throw invalid();
  const entries = (await readdir(directory)).sort();
  const expected = record.patchHash
    ? ["mockup.json", "patch.json", "record.json"]
    : ["mockup.json", "record.json"];
  if (JSON.stringify(entries) !== JSON.stringify(expected)) throw invalid();
  await readRegular(join(directory, "mockup.json")); // Reject a symlink before parsing.
  const snapshot = await readDocument(join(directory, "mockup.json"));
  if (hash(snapshot.text) !== record.specificationHash) throw invalid();
  let patch: ReturnType<typeof parseRevisionPatch> | undefined;
  if (record.patchHash) {
    const text = (await readRegular(join(directory, "patch.json"))).toString(
      "utf8",
    );
    if (hash(text) !== record.patchHash) throw invalid();
    patch = parseRevisionPatch(text);
    if (patch.baseRevision !== record.parentId) throw invalid();
  }
  return { record, snapshot, patch };
}

export async function readRevisionState(
  workspace: string,
  writing = false,
): Promise<RevisionState> {
  const pending = async () => {
    if (!writing && (await stat(join(workspace, revisionMarker)))) {
      throw new CommandError(
        "REVISION_PENDING",
        "A revision write is active or interrupted. Use revision recover after the writer stops.",
      );
    }
  };
  await pending();
  const head = await readHead(workspace);
  const path = await acceptedPath(workspace);
  if (!head) {
    const accepted = path ? await readDocument(path) : undefined;
    await pending();
    return { accepted };
  }
  const { record, snapshot } = await readSnapshot(workspace, head);
  const liveHash = path
    ? hash(await boundedJsonText(path, mockupLimits.bytes, "REVISION_DIVERGED"))
    : null;
  const entries = await readdir(historyDir(workspace), { withFileTypes: true });
  await pending();
  if (!writing && (await readHead(workspace)) !== head) {
    throw new CommandError(
      "REVISION_CHANGED",
      "The accepted revision changed during inspection. Retry.",
    );
  }
  if (
    entries.length !== record.sequence + 1 ||
    entries.some((entry) =>
      entry.name === "head.json"
        ? !entry.isFile()
        : !entry.isDirectory() || !validId(entry.name),
    )
  ) {
    throw new CommandError(
      "REVISION_HISTORY",
      "Revision history contains unexpected or missing entries. Preserve the history and inspect it before writing.",
    );
  }
  if (liveHash !== record.specificationHash) {
    throw new CommandError(
      "REVISION_DIVERGED",
      "spec/mockup.json differs from the accepted revision. Save external edits separately and restore the accepted bytes before retrying.",
      JSON.stringify({
        revisionId: head,
        expected: record.specificationHash,
        actual: liveHash,
      }),
    );
  }
  return { accepted: snapshot, record };
}

export async function revisionHistory(workspace: string, state: RevisionState) {
  const history: Awaited<ReturnType<typeof readSnapshot>>[] = [];
  const seen = new Set<string>();
  let id = state.record?.id ?? null;
  let sequence = state.record?.sequence ?? 0;
  while (id) {
    if (seen.has(id))
      throw new CommandError(
        "REVISION_HISTORY",
        "Revision history contains a cycle.",
      );
    seen.add(id);
    const entry = await readSnapshot(workspace, id);
    if (entry.record.sequence !== sequence--)
      throw new CommandError(
        "REVISION_HISTORY",
        "Revision history sequence is inconsistent.",
      );
    history.push(entry);
    id = entry.record.parentId;
  }
  const ancestors = new Set<string>();
  for (const { record } of [...history].reverse()) {
    if (record.restoredFrom && !ancestors.has(record.restoredFrom))
      throw new CommandError(
        "REVISION_HISTORY",
        "Restoration source is not an ancestor.",
      );
    ancestors.add(record.id);
  }
  if (sequence !== 0)
    throw new CommandError("REVISION_HISTORY", "Initial revision is missing.");
  return history;
}

interface Writer {
  path: string;
  preserve: boolean;
}

export async function withRevisionWriter<T>(
  workspace: string,
  operation: (writer: Writer) => Promise<T>,
): Promise<T> {
  const path = join(workspace, revisionMarker);
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new CommandError(
        "REVISION_PENDING",
        "A revision writer is active or interrupted.",
      );
    throw error;
  }
  const writer = { path, preserve: false };
  try {
    await writeFile(join(path, "owner.json"), json({ pid: process.pid }), {
      flag: "wx",
    });
    return await operation(writer);
  } finally {
    if (!writer.preserve) await rm(path, { recursive: true, force: true });
  }
}

interface Journal {
  schemaVersion: 1;
  previousHead: string | null;
  nextHead: string;
  previousSpec: string | null;
  nextSpec: string;
}

async function readJournal(stage: string): Promise<Journal> {
  const data = jsonObject(
    await readRegular(join(stage, "journal.json")),
    "journal.json",
  );
  if (
    data.schemaVersion !== 1 ||
    !validId(data.nextHead) ||
    !validId(data.nextSpec) ||
    !(data.previousHead === null || validId(data.previousHead)) ||
    !(data.previousSpec === null || validId(data.previousSpec)) ||
    data.previousHead === data.nextHead
  ) {
    throw new CommandError(
      "REVISION_RECOVERY",
      "Revision journal is invalid. Preserve all files for manual recovery.",
    );
  }
  return {
    schemaVersion: 1,
    previousHead: data.previousHead,
    nextHead: data.nextHead,
    previousSpec: data.previousSpec,
    nextSpec: data.nextSpec,
  };
}

async function rollback(workspace: string, stage: string, journal: Journal) {
  const path = await acceptedPath(workspace);
  const live = path ? hash(await readRegular(path)) : null;
  const head = await readHead(workspace, true);
  if (
    (live !== journal.previousSpec && live !== journal.nextSpec) ||
    (head !== journal.previousHead && head !== journal.nextHead)
  ) {
    throw new CommandError(
      "REVISION_RECOVERY",
      "Unexpected authoritative changes during publication. Preserve the stage and current files.",
    );
  }

  const archived = join(historyDir(workspace), journal.nextHead);
  if (await stat(archived)) {
    const { record } = await readSnapshot(workspace, journal.nextHead);
    if (
      record.specificationHash !== journal.nextSpec ||
      record.parentId !== journal.previousHead ||
      (await stat(join(stage, "record")))
    ) {
      throw new CommandError(
        "REVISION_RECOVERY",
        "Unexpected revision directory during rollback.",
      );
    }
  }
  const restoreSpec =
    live !== journal.previousSpec && journal.previousSpec !== null
      ? await readRegular(join(stage, "previous-spec.json"))
      : undefined;
  const restoreHead =
    head !== journal.previousHead && journal.previousHead !== null
      ? await readRegular(join(stage, "previous-head.json"))
      : undefined;
  if (restoreSpec && hash(restoreSpec) !== journal.previousSpec) {
    throw new CommandError(
      "REVISION_RECOVERY",
      "Prior specification backup is invalid.",
    );
  }
  if (
    restoreHead &&
    jsonObject(restoreHead, "previous-head.json").revisionId !==
      journal.previousHead
  ) {
    throw new CommandError(
      "REVISION_RECOVERY",
      "Prior revision head backup is invalid.",
    );
  }
  if (
    journal.previousHead &&
    (await readSnapshot(workspace, journal.previousHead)).record
      .specificationHash !== journal.previousSpec
  ) {
    throw new CommandError(
      "REVISION_RECOVERY",
      "Prior revision snapshot does not match the recovery journal.",
    );
  }
  if (live !== journal.previousSpec) {
    if (!restoreSpec) await rm(path!);
    else {
      const recovery = join(stage, "rollback-spec.json");
      await writeFile(recovery, restoreSpec);
      await rename(recovery, join(workspace, "spec", "mockup.json"));
    }
  }
  if (head !== journal.previousHead) {
    if (!restoreHead) await rm(headFile(workspace));
    else {
      const recovery = join(stage, "rollback-head.json");
      await writeFile(recovery, restoreHead);
      await rename(recovery, headFile(workspace));
    }
  }
  if (await stat(archived)) await rename(archived, join(stage, "record"));
  const final = await readRevisionState(workspace, true);
  if (
    (final.record?.id ?? null) !== journal.previousHead ||
    (final.accepted ? hash(final.accepted.text) : null) !== journal.previousSpec
  ) {
    throw new CommandError(
      "REVISION_RECOVERY",
      "Rollback could not verify the prior revision.",
    );
  }
}

export async function publishRevision(
  workspace: string,
  writer: Writer,
  before: RevisionState,
  record: RevisionRecord,
  text: string,
  patch: string | undefined,
  confirm: (committed: boolean) => Promise<void>,
) {
  const stage = writer.path;
  const staged = join(stage, "record");
  await mkdir(staged);
  await writeFile(join(staged, "record.json"), json(record), { flag: "wx" });
  await writeFile(join(staged, "mockup.json"), text, { flag: "wx" });
  if (patch !== undefined)
    await writeFile(join(staged, "patch.json"), patch, { flag: "wx" });
  const previousSpec = before.accepted ? hash(before.accepted.text) : null;
  if (before.accepted)
    await writeFile(join(stage, "previous-spec.json"), before.accepted.text, {
      flag: "wx",
    });
  if (before.record)
    await writeFile(
      join(stage, "previous-head.json"),
      await readRegular(headFile(workspace)),
      { flag: "wx" },
    );
  await writeFile(join(stage, "next-spec.json"), text, { flag: "wx" });
  await writeFile(
    join(stage, "next-head.json"),
    json({ schemaVersion: 1, revisionId: record.id }),
    { flag: "wx" },
  );
  const journal: Journal = {
    schemaVersion: 1,
    previousHead: before.record?.id ?? null,
    nextHead: record.id,
    previousSpec,
    nextSpec: record.specificationHash,
  };
  await writeFile(join(stage, "next-journal.json"), json(journal), {
    flag: "wx",
  });
  await rename(join(stage, "next-journal.json"), join(stage, "journal.json"));
  await confirm(false);
  const archive = join(historyDir(workspace), record.id);
  const destination = join(workspace, "spec", "mockup.json");
  await mkdir(historyDir(workspace), { recursive: true });
  await mkdir(join(workspace, "spec"), { recursive: true });
  if (await stat(archive))
    throw new CommandError(
      "REVISION_HISTORY",
      "Revision destination already exists. Preserve it and inspect history.",
    );
  let installed = false;
  try {
    await rename(staged, archive);
    installed = true;
    const currentPath = await acceptedPath(workspace);
    if (
      (currentPath ? hash(await readRegular(currentPath)) : null) !==
      previousSpec
    ) {
      throw new CommandError(
        "REVISION_CHANGED",
        "Accepted specification changed during publication.",
      );
    }
    if (previousSpec !== record.specificationHash) {
      if (previousSpec === null)
        await link(join(stage, "next-spec.json"), destination);
      else await rename(join(stage, "next-spec.json"), destination);
    }
    await rename(join(stage, "next-head.json"), headFile(workspace));
    await confirm(true);
  } catch (error) {
    if (installed) {
      try {
        await rollback(workspace, stage, journal);
      } catch (failure) {
        writer.preserve = true;
        throw new CommandError(
          "REVISION_RECOVERY",
          "Revision publication could not roll back safely. Preserve the stage and recover.",
          String(failure),
        );
      }
    }
    throw error;
  }
}

function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export async function recoverRevision(workspace: string) {
  const stage = join(workspace, revisionMarker);
  if (!(await realDirectory(stage))) return { status: "nothing-to-recover" };
  const owner = jsonObject(
    await readRegular(join(stage, "owner.json")),
    "owner.json",
  );
  if (
    typeof owner.pid !== "number" ||
    !Number.isInteger(owner.pid) ||
    owner.pid < 1 ||
    running(owner.pid)
  ) {
    throw new CommandError(
      "REVISION_PENDING",
      "Cannot recover while the recorded writer is running or its identity is uncertain.",
    );
  }
  const guard = join(stage, ".recovering");
  try {
    await mkdir(guard);
  } catch {
    throw new CommandError(
      "REVISION_PENDING",
      "Another recovery is active or interrupted.",
    );
  }
  try {
    if (!(await stat(join(stage, "journal.json")))) {
      const state = await readRevisionState(workspace, true);
      await rm(stage, { recursive: true });
      return {
        status: "discarded-staging",
        revisionId: state.record?.id ?? null,
      };
    }
    const journal = await readJournal(stage);
    const head = await readHead(workspace, true);
    if (head === journal.nextHead) {
      const state = await readRevisionState(workspace, true);
      if (
        state.record?.specificationHash !== journal.nextSpec ||
        state.record.parentId !== journal.previousHead
      ) {
        throw new CommandError(
          "REVISION_RECOVERY",
          "Published revision does not match its journal.",
        );
      }
      await revisionHistory(workspace, state);
      await rm(stage, { recursive: true });
      return { status: "committed", revisionId: head };
    }
    await rollback(workspace, stage, journal);
    await rm(stage, { recursive: true });
    return { status: "rolled-back", revisionId: journal.previousHead };
  } finally {
    await rm(guard, { recursive: true, force: true });
  }
}
