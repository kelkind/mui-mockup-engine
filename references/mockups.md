# Static mockup specifications

A workspace can accept one authoritative document at `spec/mockup.json`. Static documents follow [schema v1](../schemas/mockup.v1.json). Use [schema v2](interactions.md) for declared state, bindings, and approved actions. Workspace pins and themes stay in their own files.

```json
{
  "schemaVersion": 1,
  "id": "employee-directory",
  "name": "Employee directory",
  "screens": [
    {
      "id": "main",
      "name": "Employees",
      "viewport": { "width": 1280, "height": 800 },
      "root": {
        "id": "add-employee",
        "component": "Button",
        "props": { "variant": "contained" },
        "elements": {
          "startIcon": { "id": "add-icon", "component": "icon:Add" }
        },
        "children": ["Add employee"]
      }
    }
  ]
}
```

The fixtures cover an [employee directory with a table and a second screen](../tests/fixtures/mockups/employee-directory.json), a [settings form](../tests/fixtures/mockups/profile-settings.json), a [card dashboard](../tests/fixtures/mockups/dashboard.json), and a [dialog workflow](../tests/fixtures/mockups/invite-dialog.json).

## Document and node rules

- Document, screen, and node IDs start with a lowercase ASCII letter, contain only lowercase letters, digits, and hyphens, and are at most 64 characters long. Screen IDs are unique within the document. Node IDs are unique across all screens and element-valued properties. Reuse an ID for the same logical item in later revisions. JSON node IDs are independent of any native DOM `props.id`.
- A document has one to 20 screens and each screen has exactly one root. Each viewport dimension is a whole number between 1 and 8192 pixels. Document and screen names have at most 120 characters and contain a non-whitespace character.
- Limits are 256 KiB of UTF-8 JSON, 500 component nodes, 32 component levels, and 80 levels of general JSON nesting. Node depth counts the root as level one. The engine preserves the input bytes on creation, including whitespace and child order. Standard JSON parsing assigns the last value to duplicate object keys. Use unique object keys in authored specifications.
- Children are literal text or nested component nodes. Each `elements` entry contains a single node and must be registered for that parent component. A field cannot appear in both `props` and `elements`. Text such as `<b>{name}</b>` is literal and never becomes JSX or an expression.
- Native serializable responsive values may be used where the installed signatures accept them. Static v1 excludes bindings and events. V2 supports [approved declarative behavior](interactions.md). Raw JSX, executable handlers, refs, raw HTML injection, slot or component substitutions, and arbitrary imports remain unsupported. The `component` prop is limited to an explicit set of intrinsic tag names, including headings, text, and layout tags. Links and buttons may be represented statically. Unsafe object keys, unsupported URL schemes in URL properties, and `srcSet` are rejected. Native table components preserve their semantic tags.

## Component registry

The [curated registry](../registry/components.ts) records identity, import information, purpose, allowed content and elements, composition rules, and guidance. It includes all 62 proposed MUI Core entries.

| Group                 | Registered entries                                                                                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout                | Box, Stack, Grid, Container, Paper, Divider                                                                                                                                                     |
| Display               | Typography, Avatar, Chip, Badge, Tooltip, Skeleton                                                                                                                                              |
| Inputs                | Button, IconButton, TextField, Select, MenuItem, Checkbox, Radio, RadioGroup, Switch, FormControl, FormControlLabel, InputLabel, FormHelperText, Slider, ButtonGroup                            |
| Navigation            | AppBar, Toolbar, Drawer, Tabs, Tab, Breadcrumbs, Link, List, ListItem, ListItemButton, ListItemText, ListItemIcon                                                                               |
| Surfaces and feedback | Card, CardHeader, CardContent, CardActions, Accordion, AccordionSummary, AccordionDetails, Dialog, DialogTitle, DialogContent, DialogActions, Alert, Snackbar, CircularProgress, LinearProgress |
| Tables                | Table, TableContainer, TableHead, TableBody, TableRow, TableCell, TableFooter, TablePagination                                                                                                  |

Fifty-four entries support the static subset. Select, Slider, Drawer, Tabs, Accordion, Dialog, and Snackbar have partial support. Their registry descriptions explain static usage. Native Select options and timed Snackbar dismissal are deferred. Static v1 defers TablePagination. [Interactive v2](interactions.md) can supply its native page-change callback through an approved event.

Examples of composition include table sections under Table, rows under a section, cells under a row, Tab under Tabs, and MenuItem under non-native Select. Tooltip requires one component child. FormControlLabel requires a control through `elements.control`. The engine warns when IconButton lacks an accessible name. Validation does not establish overall accessibility or visual behavior.

`icon:<ExportName>` resolves the default export of that icon's installed subpath, for example `@mui/icons-material/Add`. The engine checks requested icons on demand. Custom components and MUI X are outside the registry.

## Validation and introspection

1. **Structure.** Ajv checks the versioned document schema. The engine separately checks IDs, limits, cross-field conflicts, and unsafe values or keys.
2. **Registry.** The engine checks registration, composition, version-appropriate support, and the element-valued property allowlist. Advisory warnings are returned separately.
3. **Installed types.** The engine verifies pinned package identities, resolves local MUI and React declarations, and type-checks a minimal JSX representation in memory. It includes the actual children, props, and element fields. It does not execute components, install packages, read a workspace TypeScript config, or emit React files. The engine uses strict TypeScript with declaration-library checking skipped, matching the theme validation setup.

Availability describes the evidence from the installed declarations. `available` means a local value export was found. `unavailable` means the installed declarations lack the requested value export or icon module. `unknown` means the package or declarations could not be verified. Runtime module loading and visual rendering are future checks.

`component inspect` reports up to 45 advisory properties, prioritizing MUI declarations over inherited DOM properties. It uses call or construct signatures to collect names, required status, simple primitives and small finite literal unions, documentation, and deprecation tags when recoverable. Overload merging and conditional or polymorphic types are approximate. An omitted property can still be valid, and a listed native property can be outside the engine's static subset. The actual JSX check determines type compatibility.

Errors include a code and structured diagnostics for structure, registry, export, and type failures. Diagnostics use JSON Pointers. Where possible, type errors carry the node ID, component, and TypeScript code. If TypeScript reports an overload failure at the JSX tag, the engine uses the implicated attribute when it can identify one and otherwise points to the node. Original JSON line and column numbers are not calculated.

## Commands and lifecycle

```sh
npm run build
npm run --silent cli -- component list demo
npm run --silent cli -- component inspect demo Button
npm run --silent cli -- component inspect demo icon:Add
npm run --silent cli -- spec inspect demo
npm run --silent cli -- spec validate demo --file tests/fixtures/mockups/employee-directory.json
npm run --silent cli -- spec create demo --file tests/fixtures/mockups/employee-directory.json
```

Workspace initialization creates no spec. Inspect reads the accepted file and reports `missing` if absent. Validate can read a candidate outside the workspace and has no persistent side effects. Create validates and stages the candidate, publishes it with an atomic no-clobber hard link, and starts revision history. Duplicate creates fail, including competing writers. The workspace filesystem must support hard links. The initial head and snapshot are committed together through the [revision transaction](revisions.md).

Use [ID-targeted revisions](revisions.md) to update an accepted specification and inspect selected screens or nodes. Specification operations preserve dependency and theme files. [Native React generation](generation.md) can publish screen modules from the accepted document.

## Compatibility and verification

Use the native APIs of the pinned MUI version. In the tested packages, MUI 5 accepted Grid `item` and `xs` and rejected the newer `size` prop. MUI 7 and 9 accepted `size` and rejected legacy Grid item props. MUI 5 rejected Button `loading`, while MUI 7 and 9 accepted it. No props are translated between versions.

Run `npm test` for offline tests and `npm run test:mockups:integration` for the registry-backed suite. The integration suite validated the fixtures, invalid props, imports, and version-specific variants on MUI 5.18.0, 7.3.11, and 9.6.0 (npm's stable tag at verification). It checked repeated validation, accepted document bytes, and unchanged dependency and theme files, then removed its temporary workspaces. The sandbox required approval for live registry access. Verification used Node.js 26.5.0 and npm 11.17.0 on macOS arm64.
