# Native React generation

Build the engine and run generation against an accepted workspace document.

```sh
npm run build
npm run --silent cli -- generate demo
npm run --silent cli -- generation inspect demo
npm run --silent cli -- generate demo --force
```

Generation reads the current [accepted revision](revisions.md), or a legacy workspace before revision adoption. It needs an accepted `spec/mockup.json`, a current `theme.json` and `src/theme.ts`, and the exact installed packages recorded by the workspace. It checks the package manifest and lockfile against those pins. It neither installs packages nor repairs theme artifacts. Inspection needs no registry access and can compare recorded inputs even when installed packages are absent.

## Source conventions

`src/generated/` is engine-owned. It contains `index.ts`, one TSX module per screen under `screens/`, and `manifest.json`. Other workspace source, including `src/theme.ts`, stays under its existing ownership. The index exports named screen components in specification order. Each screen is independently importable. [Standalone export](export.md) reuses these verified modules and the native theme.

The filename is `screens/screen-<screen-id>.tsx`. Names derive from the stable ID. For example, `profile-settings` becomes `ProfileSettingsScreen`. A hyphen before a letter capitalizes that letter. Other hyphens become underscores, so `profile--settings` and `profile-1` become `Profile_SettingsScreen` and `Profile_1Screen`. This preserves ID distinctions without using screen display names or screen position.

Both specification validation and generation use the same registry-driven emitter. Imports are deduplicated within a screen and sorted by module and component name. Native components use their registry export names. Icons import their native subpaths and use an `Icon` suffix locally. If a name is taken, a deterministic `$2`, `$3`, and so on resolves the collision. React's automatic JSX runtime supplies the JSX transform. [V2 screen behavior](interactions.md) uses typed local state and generated native callbacks, with scenario inputs supplied by the shell.

```tsx
import AddIcon from "@mui/icons-material/Add";
import { Button } from "@mui/material";

export function EmployeesScreen() {
  return (
    <Button variant="contained" startIcon={<AddIcon />}>
      {"Add employee"}
    </Button>
  );
}
```

Prettier formats the complete modules and index with a fixed TypeScript parser and LF line endings. Screen JSX uses native props and components, retains child and style-object order, and serializes text as literal values. Whitespace-only children use static template literals to prevent the formatter from merging them. Viewport dimensions live in the manifest and never add layout wrappers. The [preview shell](rendering.md) mounts the selected screen and applies the workspace theme once using `ThemeProvider`. It keeps any instrumentation in a disposable source variant.

## Shared validation and source mapping

The engine validates structure, registry rules, and declared behavior, emits candidate code, formats it, and checks the exact formatted screen files and index with strict TypeScript. It also checks the existing theme source in the same compiler program. Source files are virtual during validation. Native imports must resolve to declarations from the pinned workspace install. No component code executes.

The shared mapper walks the emitted JSX syntax alongside the specification. For generation it parses the formatted source and records ranges against the actual published bytes. Ranges use zero-based UTF-16 offsets with an exclusive end and include the node ID, component ID, and JSON Pointer. The enclosing manifest screen supplies the screen ID and file path. Prefer the first containing range, since inner ranges precede enclosing ones. Element-valued nodes are mapped in their own right. Maps cover components, attributes, literal children, and nested JSON values. Imports and formatting-only text can fall outside node ranges. Type errors also report generated file, line, and column when available.

## Manifest and reproducibility

The [manifest v1 schema](../schemas/generation.v1.json) describes the generator and formatter versions, input hashes, exact workspace pins, file hashes, and screen records with viewport and source ranges. This excerpt omits the pins and full digests.

```json
{
  "schemaVersion": 1,
  "generatorVersion": "react-screen-v1",
  "formatterVersion": "3.8.1",
  "inputs": {
    "specification": "<sha256>",
    "theme": "<sha256>",
    "themeSource": "<sha256>",
    "lockfile": "<sha256>",
    "packageManifest": "<sha256>"
  },
  "screens": [
    {
      "id": "employees",
      "exportName": "EmployeesScreen",
      "file": "screens/screen-employees.tsx",
      "viewport": { "width": 1280, "height": 800 },
      "ranges": [
        {
          "start": 147,
          "end": 218,
          "path": "/screens/0/root",
          "nodeId": "add-employee",
          "component": "Button"
        }
      ]
    }
  ],
  "files": {
    "index.ts": "<sha256>",
    "screens/screen-employees.tsx": "<sha256>"
  },
  "integrity": "<sha256>"
}
```

Hashes are lowercase hexadecimal SHA-256 of exact input and output bytes. Manifest integrity is the SHA-256 of compact `JSON.stringify` of the manifest without its `integrity` field. It detects accidental manifest edits and does not authenticate a workspace against deliberate tampering. The on-disk manifest uses two-space JSON indentation and a final LF. No timestamps, absolute paths, or random IDs are emitted. Identical inputs and tool versions reproduce the same bytes. A whitespace-only change in authoritative JSON changes its input hash even when generated TSX is semantically identical. Native style objects retain authored ordering.

## Publication and recovery

Generation reserves `src/.generation-write/`, stages the validated tree, and rechecks the authoritative inputs and the existing generated tree before publication. It moves old output to `previous/`, renames the staged candidate into place, and rechecks the inputs again. On failure it restores the previous directory when possible. The reservation remains visible throughout the directory swap, which can briefly leave `src/generated/` absent. Readers that need a consistent view should use `generation inspect` outside active writes.

| Inspection status | Meaning                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `missing`         | A generation has yet to be published.                                                            |
| `current`         | Inputs and owned artifact hashes match.                                                          |
| `stale`           | Input bytes, prerequisites, or tool versions changed.                                            |
| `damaged`         | A tracked artifact is missing or modified.                                                       |
| `blocked`         | The manifest is untrusted or unsupported, or the directory contains untracked or unsafe entries. |
| `pending`         | A generation writer is active or a transaction was interrupted.                                  |

Missing tracked files can be regenerated normally. Modified tracked files require `--force` after saving edits elsewhere if needed. A successful regeneration removes obsolete tracked files. Neither mode deletes untracked files or replaces a nonempty directory without a trusted manifest. Move unexpected files out of the generated directory. If ownership cannot be verified, preserve the whole directory elsewhere before generating again.

If a transaction was interrupted, confirm that its writer has stopped. Preserve the staging directory while examining it. If `previous/` exists, move any current output aside and restore `previous/` to `src/generated/`. If there is no backup, keep a complete published directory or move questionable output aside. Then move the leftover `.generation-write/` directory out of `src/`, inspect the recovered output, and regenerate if needed. Recovery never requires changing the specification or theme. The transaction coordinates engine writers. It does not provide power-loss durability or synchronize arbitrary external filesystem edits.

## Verification

Run `npm test` offline or `npm run test:generation:integration` for real installed packages. On macOS arm64 with Node.js 26.5.0 and npm 11.17.0, the live suite passed on MUI 5.18.0, 7.3.11, and 9.6.0, the stable npm tag at verification. It applied a custom theme, independently compiled workspace source, exercised native version-specific properties, verified byte-for-byte repeatability and integrity recovery, and removed temporary workspaces. Registry access for the integrations required sandbox approval.
