# Development roadmap

| Phase                                           | Deliverable                                                                                                                                                                               |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Project foundation                           | Strict TypeScript, formatting, CLI help, a smoke test, and project documentation. Run `npm ci`, `npm run build`, `npm test`, `npm run format:check`, and `npm run cli -- help` to verify. |
| 2. Version resolution and dependency management | Resolve major, exact, and latest stable requests. Validate peers, stage isolated installs, and restore from lockfiles. See [workspace dependencies](workspaces.md).                       |
| 3. Theme configuration                          | Validate declarative theme options against installed MUI and generate a native TypeScript module. See [workspace themes](themes.md).                                                      |
| 4. Component schema and registry                | Validate multi-screen documents with stable IDs, a curated registry, and installed JSX signatures. See [static mockup specifications](mockups.md).                                        |
| 5. Deterministic React generation               | Publish type-checked native screen modules, a named export index, and a reproducible manifest. See [native React generation](generation.md).                                              |
| 6. Browser rendering                            | Render loopback Vite previews and per-screen Chromium screenshots with diagnostics and partial geometry. See [native browser rendering](rendering.md).                                    |
| 7. Revision engine                              | Validate and publish ID-targeted edits with previews, semantic analysis, history, and restoration. See [specification revisions](revisions.md).                                           |
| 8. UI states and interactions                   | Compile typed state, controlled MUI events, navigation, and scenario captures. See [declarative interactions](interactions.md).                                                           |
| 9. Standalone export                            | Publish independently validated React applications and screen source. See [standalone export](export.md).                                                                                 |
| 10. Skill instructions                          | Route natural-language requests through the existing CLI. See the [skill](../SKILL.md) and [usability exercise](usability.md).                                                            |

## Future extensions

Evaluate installed-version coverage and more workflow examples first. Separately design collection identity and filtering, user asset packaging, and MUI X dependency selection before extending the core. Browser-based authoring and production application integration remain separate projects.
