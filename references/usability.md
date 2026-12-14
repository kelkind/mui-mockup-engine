# Phase 10 usability exercise

## Brief

Create an employee management mockup in MUI 7 with a compact professional light theme. Show a synthetic employee directory, let users open an invitation draft, enter details, cancel, and navigate to Employee settings. The settings page is an overview. The prototype uses fixed records, editable local fields, and no invitation delivery or persistence.

## Results

| Request                                         | Observed result                                                                                                                                                                                                               |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create the mockup                               | Initialized MUI 7.3.11 and provisioned Vite. Inspected TextField, Dialog, and Button. Validated and accepted a newly authored v2 spec with two screens, generated native source, and rendered both screens.                   |
| Make search narrower and move the invite button | Previewed and applied a two-operation patch. Search width decreased from 340 to 240 px at the desktop layout. The same button ID moved to the header before Employee settings.                                                |
| Change primary color to burgundy                | Changed only the authoritative `palette.primary.main` value to `#802044` through theme validation and application. Regenerated with the new theme.                                                                            |
| Add a form control                              | Previewed and applied a four-operation patch adding a controlled optional Job title and including it in both cancel and dialog-close resets.                                                                                  |
| Capture the invitation scenario                 | Captured `open-invitation` with a sample name and work email. Inspected the image and capture diagnostics. Live foreground preview verified entry, field editing, cancel/reset, and navigation to Employee settings and back. |
| Restore the earlier design                      | Restored the layout revision byte for byte, removing Job title and preserving the burgundy theme. Regenerated both default captures. Render inspection marked those captures current and the prior scenario capture stale.    |
| Export the app                                  | Previewed eligibility and exported both screens with Employees as the entry screen.                                                                                                                                           |
| Export one screen                               | Exported Employees source with its theme, exact dependency manifest, and typed navigation callback. Settings remains a logical navigation target.                                                                             |

This was a guided exercise in the implementation session. It did not use an independent agent or measure model tokens.

Both specification patch previews identified Employees as the only affected screen and Settings as reusable. The Settings specification subtree matched the original through both revisions and restoration. The theme was a separate transaction, with a broader capture refresh. The retained captures had zero render warnings. Both export modes passed source checks, an isolated dependency install, strict type checking, and the Vite production build. The component export used an independent consuming harness. Preview browser checks ran against the workspace before restoration. The exports were temporary verification outputs.

## Evidence

The original run retained local screenshots and accepted JSON snapshots under `artifacts/skill-demo/`. The distribution excludes this directory. The maintained [invitation fixture](../tests/fixtures/prototypes/invitations.json) and [rendering guide](rendering.md) provide a reproducible starting point for reviewing a similar interactive workflow.

## Efficiency and lessons

- Inspected three components and made zero component-list calls. The installed type and callback results were sufficient for the two-screen design.
- Made zero full specification reads through `spec inspect` during the two targeted edits. The three layout node responses totaled 3,654 bytes. The outline added 15,234 bytes for initial structure discovery. The three form node responses totaled 6,788 bytes. The original candidate file was 22,036 bytes. These are measured response/file sizes for this exercise, without asserting general context savings.
- The layout and form patches were 559 and 1,802 bytes respectively. Adding the optional field required explicit state, binding, and reset edits. The interaction guide now calls out cancellation and reset review.
- Kept scope separate for the two accepted spec patches. An outline is useful when IDs are unknown, but can be larger than the set of targeted results. The routing now makes it conditional. A component inspection can also be sizeable, so retrieve only missing prop or behavior evidence.
- Scenario capture requires both screen and scenario IDs. Restore revisits specification state only, and its preceding captures can still exist on disk. The guides explicitly route these details through scenario selection and freshness inspection.
- Registry lookup failed under sandbox restrictions and advanced after approval. Export rejected the macOS /tmp alias. Using the canonical existing parent resolved it, and the export guide now explains that step. Chromium was already cached. Exports required isolated installation and build. The engine stayed unchanged during the exercise.

The exercise ran on macOS arm64 with Node.js 26.5.0, npm 11.17.0, and Chromium 151.0.7922.34. It exercised routing from an existing checkout and CLI invocation from another directory. Automatic discovery in a freshly registered Codex session was outside the exercise.
