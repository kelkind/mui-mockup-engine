# Architecture

## Engine and agent

The Node.js and strict TypeScript engine owns workspace operations, validation, version resolution, revision application, and artifact generation. Its CLI and automated tests run independently of an AI agent. Given the same accepted spec, pinned inputs, and generator version, code generation should produce the same files.

The AI agent interprets requirements, asks design questions, chooses layouts and components, and proposes specifications or targeted edits. It uses engine diagnostics to revise proposals. The engine applies explicit inputs and owns all commits to the accepted specification.

## Workspace isolation and dependencies

Each mockup under `workspaces/` owns its accepted JSON, theme configuration, renderer package manifest and lockfile, and artifact output. Separate install roots allow mockups to use different MUI and React versions. Keep the engine's root manifest and lockfile independent of renderer packages.

A workspace records the user's requested MUI major, exact version, or latest stable release and the resulting exact pins. The engine checks the fixed direct package set against registry metadata, and npm checks peers and resolves the wider dependency graph. Initialization commits a fully installed staged project. Restoration runs from the existing lockfile. Future MUI X packages will have independent selectors. See [workspace dependencies](workspaces.md) for CLI usage and the complete policy.

## Theme configuration

Each workspace owns a declarative `theme.json`. Structural JSON Schema checks, strict TypeScript using the installed declarations, and native MUI construction gate theme writes. The derived `src/theme.ts` can be regenerated from JSON and exported without the engine. See [workspace themes](themes.md) for the supported options and recovery rules.

## Specification and revision lifecycle

Phase 4 accepts an initial `spec/mockup.json` only after structural, registry, and installed-version JSX validation. The registry determines static composition and import identity. The installed declarations determine native compatibility. JSX used for checking stays in memory. See [static mockup specifications](mockups.md) for the schema, CLI, and lifecycle.

Phase 7 implements ID-targeted revisions, previews, targeted inspection, snapshot history, and restoration. See [specification revisions](revisions.md). The lifecycle is:

1. Accept a candidate JSON specification or a targeted edit against an accepted revision. Keep stable IDs for unchanged components and references across edits.
2. Apply edits to a candidate copy. Validate structure with JSON Schema and Ajv, then check cross-references, component compatibility, and workspace constraints. JSON carries declarative data only and cannot execute arbitrary JavaScript.
3. Commit a candidate only after all checks succeed. Reject invalid or stale changes while preserving the last valid revision. Report actionable diagnostics with the failing JSON path or component ID when available.
4. Generate React TypeScript from the accepted JSON using actual MUI components. Browser rendering and screenshots consume the generated app. A generation or rendering failure reports its stage and preserves the accepted spec and any previously successful artifacts.

## Artifact lifecycle and extensibility

JSON is the source of truth. Phase 5 publishes native screen components only after checking the exact formatted TSX against workspace-local types. The generation manifest tracks input and output hashes and maps TSX ranges to specification nodes. Generated screen modules can be imported without the engine. See [native React generation](generation.md) for publication and recovery.

Mockup schema v1 represents static screens. V2 adds local typed state, approved events, navigation, and scenarios while retaining stable references. The shared emitter compiles behavior into native React, and the preview shell supplies scenario overrides. See [declarative interactions](interactions.md).

## Browser preview

Phase 6 renders a verified generation snapshot through a temporary native React/Vite preview and a pinned Chromium browser. Render manifests track per-screen inputs, file integrity, diagnostics, and optional geometry. Browser instrumentation stays in the preview variant. See [native browser rendering](rendering.md) for provisioning, safety, and recovery.

## Standalone export

Phase 9 copies the accepted native source and theme to an isolated verification project and publishes either a conventional Vite app or independently consumable screen source. The export is a developer-owned handoff. See [standalone export](export.md).

## Skill orchestration

The [skill entry point](../SKILL.md) routes natural-language intent to focused workflow references and calls the engine as an ordinary CLI client. The agent authors candidate inputs and reviews results. It adds no runtime dependency and owns no acceptance or publication decisions. An optional Markdown design brief is planning context outside revision history.

## Open decisions

- Define the renderer compatibility matrix and determine whether future transitive conflicts warrant trying a bounded set of alternate direct pins.
- Establish browser-level theme fidelity as part of rendering and define the policy for future theme schema versions.
- Define future schema migrations and coordination beyond workspace-local revision transactions.
- Define responsive overrides, interaction semantics, and browser fidelity controls once generation and rendering requirements are concrete.
- Decide renderer cache and artifact retention policies, optional distributable package formats, and a supported Node version matrix.
