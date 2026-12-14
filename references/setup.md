# Skill setup and invocation

Use the full project checkout. Its root contains SKILL.md, package.json, the lockfile, engine, schemas, registry, and references. An isolated copy of SKILL.md cannot run the engine.

For Git-based installation in OpenCode or Codex, follow the [distribution README](../README.md). For Codex discovery, place a full checkout at a user skills location such as `$HOME/.agents/skills/mui-mockup-engine`, or use `.agents/skills/mui-mockup-engine` under the consuming repository for project scope. A directory link to a complete checkout also keeps skill and engine together. Keep that checkout writable if using its default workspace root. Start a fresh Codex session if the skill list needs refreshing. Select the skill in the picker or invoke it explicitly with `$mui-mockup-engine` followed by the request. Its description also allows automatic selection for MUI mockup work. For a checkout outside discovery locations, explicitly provide the path to its SKILL.md in the request.

For example, invoke `$mui-mockup-engine Create a compact employee directory mockup using MUI 7 and show a screenshot.`

Open references relative to the loaded SKILL.md. From any working directory, use the checkout as the subprocess working directory, or use the following with an absolute path supplied by the current environment.

```sh
npm --prefix "$skill_root" ci
npm --prefix "$skill_root" run build
npm --prefix "$skill_root" run --silent cli -- help
```

Set `MUI_WORKSPACES_DIR` to an absolute directory when workspaces should live outside the checkout. Keep the same value for the entire workflow. The default is `workspaces/` under the CLI working directory, which npm sets to the package root for npm scripts. Resolve input and output paths from the caller before passing them to the CLI.

Use the verified Node.js 26.5.0 and npm 11.17.0 combination or a compatible Node/npm environment. The pinned Vite requires Node `^20.19.0 || >=22.12.0`. Consult [workspace provisioning](workspaces.md), [Chromium setup](rendering.md#provisioning-and-isolation), and [export dependencies](export.md#dependencies-and-portability) for stage-specific needs. Allow writes to the checkout for installation/build, the workspace root, temporary staging, and an explicitly chosen export location. Browser work needs local loopback and permission to launch Chromium. Install the pinned Playwright Chromium from the engine root only when needed.

Provisioning can require npm registry access and browser download access. With dependencies installed, inspection, authoring, validation, revisions, generation, and provisioned rendering can run offline. A real export still needs usable cached packages or registry access for its independent install. Export preview is read-only and offline.

See the [Codex skill discovery conventions](https://learn.chatgpt.com/docs/build-skills) for the supported user and project locations.
