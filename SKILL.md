---
name: mui-mockup-engine
description: Create and revise native React and Material UI mockups from use cases. Use for MUI prototype workspaces, themes, interactive screens and scenarios, screenshot capture, local browser preview, and React export. Applies to mockup and prototype work.
---

# MUI mockup and prototyping

Translate requirements into candidate JSON designs and use the deterministic engine to validate, accept, generate, render, and export them.

## Start here

Resolve paths from this SKILL.md. Run commands from the engine root beside it. Read [setup](references/setup.md) on first use, when running from a different directory, or when provisioning fails. Examples use `npm run --silent cli --` as the command prefix.

Use the workspace named by the user or unambiguously established in the conversation. If unclear, run `list`, inspect plausible candidates, and ask only if ambiguity remains. Run `inspect <workspace>` before existing-workspace changes to confirm pins and lifecycle status. For specification work, use the accepted revision returned by targeted inspection. For new work, choose an unused name and retain the requested MUI selector. The default is latest stable.

## Route the request

| Intent                                                                    | Read and act                                                                                                                                                                             |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New workspace or first design                                             | [Creation](references/creation.md). Consult [design](references/design.md) and the relevant [composition patterns](references/components.md).                                            |
| Continue, change layout/content, add or remove screens, restore or undo   | [Revisions](references/revisions.md#agent-workflow). Use `spec outline` when IDs are unknown and `spec inspect --node` or `--screen` for the smallest relevant scope.                    |
| Global typography, palette, shape, or theme defaults                      | [Themes](references/themes.md#agent-workflow).                                                                                                                                           |
| Controls, state, navigation, conditional visibility, scenario definitions | [Interactions](references/interactions.md#agent-workflow), plus revisions for an accepted spec.                                                                                          |
| Capture a screen or named scenario, or start a foreground preview         | [Rendering](references/rendering.md#agent-workflow).                                                                                                                                     |
| Inspect existing artifacts                                                | Use the appropriate `generation inspect`, `render inspect`, `theme inspect`, or `revision history` command. Read the corresponding reference when interpreting freshness or diagnostics. |
| Hand off standalone React or screen source                                | [Export](references/export.md#agent-workflow).                                                                                                                                           |
| Diagnose a failed prerequisite or operation                               | [Troubleshooting](references/troubleshooting.md) and the reference for the failing stage.                                                                                                |

Load only the selected references. Inspect individual installed components for props, composition, or approved behavior. Use the list when names are uncertain. Retrieve full specifications only for genuinely cross-cutting work requiring the whole document.

For mixed requests, plan each lifecycle separately. Validate proposals before writing where possible, apply the requested theme through its lifecycle, then preview the spec patch against the effective theme and current revision. Refresh derived artifacts once after the commits. Theme and revision updates are separate transactions. Report any partial completion. For a preview, capture, or export request, satisfy prerequisites through the appropriate lifecycle. Preserve a distinct read-only inspection or export-preview request.

## Authority and reporting

- Accepted specification JSON and theme JSON are authoritative. Use revision preview/apply, restore, or undo for existing specifications and theme commands for theme changes. Generated React and screenshots are derived. Preserve stable IDs, unrelated content, accepted theme values, dependency pins, and developer-owned exports.
- Let engine validation gate every write. Never bypass history, edit generated JSX to redesign, suppress errors, invent props or events, execute code through JSON, change an existing workspace's MUI version, or upgrade dependencies implicitly. Network access is limited to documented provisioning. Keep prototype workflows simulated and label their limits.
- Make reversible cosmetic decisions from the user's preferences and native MUI defaults. Ask when an unresolved choice would materially change the result. Keep business rules, permissions, data relationships, and production behavior grounded in what the user supplied.
- Report the workspace, pinned MUI, theme and screens on creation. For revisions report what changed and which screens were affected. Show or link actual current captures, and say when visual review was unavailable. For export give mode, destination, screens, versions, completed checks, and handoff limitations. Surface essential assumptions or blockers. Reserve raw diagnostics, schemas, and manifests for troubleshooting.
