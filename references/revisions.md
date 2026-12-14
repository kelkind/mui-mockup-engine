# Specification revisions

Preview and apply transform an isolated copy of the accepted JSON and reuse structural, registry, and installed-version TypeScript validation. Intermediate designs may be temporarily invalid if each operation is structurally safe and the final candidate passes every check. Revisions work offline with the workspace dependencies installed. They require no browser.

## Patch format

The [version 1 patch schema](../schemas/revision-patch.v1.json) requires a base revision ID, description, and one to 100 ordered operations. The maximum patch size is 256 KiB. Property paths contain one to 16 literal object keys. The schema rejects unknown fields, unsafe keys, and unsupported operations.

```json
{
  "schemaVersion": 1,
  "baseRevision": "0000000000000000000000000000000000000000000000000000000000000000",
  "description": "Clarify the employee toolbar",
  "operations": [
    {
      "op": "setText",
      "nodeId": "add-employee",
      "index": 0,
      "text": "Invite employee"
    },
    {
      "op": "setProp",
      "nodeId": "add-employee",
      "path": ["variant"],
      "value": "outlined"
    },
    {
      "op": "insertNode",
      "parentId": "directory-toolbar",
      "position": { "placement": "after", "siblingId": "add-employee" },
      "node": {
        "id": "directory-hint",
        "component": "Typography",
        "children": ["Search by name or team"]
      }
    }
  ]
}
```

Replace the illustrative ID with the current `revisionId` from inspection. This [patch fixture](../tests/fixtures/revisions/employees.patch.json) targets the [employee directory](../tests/fixtures/mockups/employee-directory.json).

| Operation                    | Fields and behavior                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setProp`, `unsetProp`       | Use `nodeId` and `path`. Set takes `value`. The first segment names the native prop. Set can create the outer props object. Intermediate objects must already exist. Paths cannot traverse arrays. Replace the entire array with set when needed. Unset requires an existing key. CSS keys can be literal segments such as `["sx", "&:hover", "color"]`. |
| `insertNode`                 | Use `parentId`, `position`, and a complete `node`. The parent can start with an absent or empty children array.                                                                                                                                                                                                                                          |
| `removeNode`                 | Use `nodeId` for a child-array node. Removes its subtree. Use screen removal for an entire screen and `unsetElement` for an element-valued property.                                                                                                                                                                                                     |
| `moveNode`                   | Use `nodeId`, destination `parentId`, and `position`. Moves child-array nodes and preserves their subtrees and IDs. A node can move across screens if the resulting composition is valid.                                                                                                                                                                |
| `replaceNode`                | Use `nodeId` and a complete replacement `node` with the same root ID. Screen roots, children, and element nodes can be replaced. Include every old prop or child that should remain.                                                                                                                                                                     |
| `setText`                    | Use `nodeId`, zero-based `index` in the current children array, and literal `text`. The index must hold text.                                                                                                                                                                                                                                            |
| `setElement`, `unsetElement` | Use `nodeId` and `property`. Set takes a complete `node`. Replacing an occupied property requires `replace: true` and the existing element root ID. Use explicit unset then set to introduce a new identity.                                                                                                                                             |
| `addScreen`, `removeScreen`  | Add appends a complete `screen`. Remove uses `screenId` and removes that screen's subtree. The final design must have at least one screen.                                                                                                                                                                                                               |
| `updateScreen`               | Use `screenId` and `changes` containing `name`, a complete `viewport`, or both.                                                                                                                                                                                                                                                                          |
| `updateDocument`             | Use `changes: { "name": "New display name" }`. Stable document and screen IDs are immutable through these update operations.                                                                                                                                                                                                                             |

`position` takes `{ "placement": "first" }` or `{ "placement": "last" }`. Both insert at index zero in an empty collection. A `before` or `after` position also requires the `siblingId` of a direct destination child. Moves calculate the insertion point with the moving node excluded. A node cannot move into its descendant. Duplicate IDs are rejected after each operation because subsequent targets would be ambiguous.

## Inspection and preview

```sh
npm run --silent cli -- spec outline demo
npm run --silent cli -- spec inspect demo --screen employees
npm run --silent cli -- spec inspect demo --node add-employee
npm run --silent cli -- revision preview demo --file /path/to/patch.json
npm run --silent cli -- revision apply demo --file /path/to/patch.json
npm run --silent cli -- revision history demo
npm run --silent cli -- revision inspect demo --revision "$revision_id"
npm run --silent cli -- revision diff demo --from "$old_revision_id" --to "$revision_id"
npm run --silent cli -- revision restore demo --revision "$old_revision_id"
npm run --silent cli -- revision undo demo
```

The outline lists stable IDs, components, screen membership, JSON pointers, and structural relationships. Node inspection returns the selected subtree, its attachment, and a window of up to 24 sibling IDs. Plain `spec inspect` still returns the full document. Preview returns operation results, warnings, and semantic changes without the full candidate. Operation errors include a zero-based operation index. Final validation errors keep their JSON pointer and report related operation indexes when identifiable.

The summary distinguishes direct operation targets from added, removed, moved, and replaced nodes and structural effects on ancestors or descendants. It reports changed screen metadata, affected and unchanged screens, and render or reuse candidates. A snapshot diff can report multiple participants in a sibling reorder because it has no recorded move intent. A patch that ends with the same design returns `no-change`, keeps original bytes, and creates no history entry. Committed patches serialize deterministically and preserve unaffected values and meaningful ordering. Semantic changes describe the document and cannot predict pixels.

V2 behavior can be revised with explicit state, binding, event, scenario, and visibility operations. Use an explicit migration operation to enable v2 before editing a legacy specification. See [interactive revisions](interactions.md#revisions-and-verification).

## History and consistency

`spec create` starts history with the original specification bytes. An existing workspace can adopt its accepted file with `revision init <workspace>`. Adoption validates the file and preserves its bytes. Until adoption, inspection reports a null revision ID, legacy generation remains available, and revision preview and apply require initialization.

The authoritative file remains `spec/mockup.json`. The `revisions/head.json` pointer identifies the latest accepted revision. Each `revisions/<id>/` holds a complete `mockup.json`, checksummed `record.json`, and original `patch.json` when applicable. The record holds sequence, parent, description, specification SHA-256, validation input identities and warnings, semantic changes, and restoration origin. The revision ID hashes the record body, including the parent and specification digest. Two revisions can have the same specification hash. History is linear, newest first, and stores no timestamps or per-revision artifacts.

Only one CLI writer holds `.revision-write/` at a time. Stale patches return expected and actual base IDs and require a new proposal. The engine verifies that authoritative bytes match the accepted snapshot and checks theme and dependency identities before and after publication. If initialized JSON was edited externally, preserve the edit elsewhere and restore the exact accepted bytes from the archived snapshot. Then express the intended change as a fresh patch. An external edit never becomes an accepted revision implicitly.

## Publication, recovery, and restoration

The writer stages a snapshot, previous spec and head backups, and a journal. It publishes the archive, atomically updates the authoritative JSON, and renames the head pointer last. A pending marker prevents readers from treating an interrupted state as consistent. Failures roll back engine-owned changes when the files match the journal. This coordinates engine writers and does not provide power-loss durability.

After confirming the interrupted writer stopped, run `npm run --silent cli -- revision recover demo`. Recovery checks the journal and confirms a committed head or restores the previous accepted state. Staging with no journal can be discarded because publication had yet to start. If the journal is corrupt, the writer identity is uncertain, or recovery finds unexpected bytes, preserve the stage and live files for manual inspection. An interrupted recovery can leave an empty `.recovering/` guard inside the stage. Remove it only once recovery has stopped, then retry.

Restoration verifies the historical snapshot, validates it against current installed MUI types, and appends a new record with the current head as parent. It preserves historical bytes and records the restored revision as its origin. Undo follows the same path for the immediate acceptance parent, including when the current revision is itself a restoration.

## Artifact invalidation and verification

Revision commits leave derived files in place. A changed specification hash stales generation. After explicit regeneration, rendering evaluates each screenshot against its screen source, viewport, theme, browser environment, and instrumentation inputs. An unaffected screen can remain reusable. Removed screen captures stay on disk for inspection. The skill can use preview's affected screen IDs to orchestrate generation and targeted rendering as separate commands.

Run `npm test` offline or `npm run test:revisions:integration` with registry and Chromium access. The live suite uses temporary workspaces to verify preview, application, stale and invalid rejection, per-screen reuse, and exact recovery of the initial screenshot after restoration.

## Agent workflow

1. Identify the requested behavior or appearance and the affected screen or node IDs. Use the outline for discovery and inspect only relevant subtrees and attachment context. Read a full screen when references span the screen. Read the entire spec only when changes genuinely span its structure.
2. Prepare a separate patch with the current accepted `revisionId`. Use the smallest operations in the table above, preserving IDs. For screen removal, verify navigation references and include requested remedies in the same patch. Use [interactive operations](interactions.md#revisions-and-verification) when needed.
3. Run revision preview. Read the operation diagnostics and compare the affected nodes and screens with the requested scope. If unexpected changes appear, revise the patch or resolve material ambiguity. A `no-change` preview requires no apply. For stale bases, reread the accepted revision and reassess intent before writing a new patch. Never auto-rebase. For invalid paths, props, missing targets, or unsupported operations, inspect the specific target or capability.
4. Apply the reviewed patch, then explicitly generate. Render the affected or requested screens and scenarios, using render inspection to preserve reusable captures. A failed generation or render does not undo an accepted revision. Report which stage succeeded and follow [recovery](troubleshooting.md).
5. For requested undo, check history and use revision undo. For a specific restore, inspect the target and use revision restore. Regenerate and refresh affected captures after either. Restoring a specification does not restore theme settings.
