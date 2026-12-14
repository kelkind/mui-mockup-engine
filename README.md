# MUI Mockup Engine v1.0

Build, revise, and render native React and Material UI mockups from declarative specifications. The same [skill](SKILL.md) drives the local TypeScript engine in Codex and OpenCode. The distribution is a private Git checkout. The internal npm package remains private and keeps its existing version and dependency pins.

## Requirements

- Git and read access to the private repository. Set up GitHub SSH or a credential manager before cloning. Keep credentials in the host credential store.
- Node.js and npm. Node.js 26.5.0 and npm 11.17.0 are the verified pair. The locked test runner accepts Node `^22.12.0 || ^24.0.0 || >=26.0.0`; use an actively supported release in that range with npm that supports lockfile v3.
- Codex or OpenCode for the agent workflow. The CLI itself runs without either host.
- npm registry access for a fresh install and new MUI workspace provisioning, or a suitably populated cache. Browser rendering also needs the pinned Playwright Chromium, loopback access, and permission to start browser processes.

## Install from Git

After the repository is created, replace `OWNER/REPOSITORY` below with its private GitHub path. Choose one install location. The shared user location works across Codex and OpenCode.

```sh
repo_url='git@github.com:OWNER/REPOSITORY.git'
skill_root="$HOME/.agents/skills/mui-mockup-engine"
mkdir -p "$(dirname "$skill_root")"
git clone "$repo_url" "$skill_root"
npm --prefix "$skill_root" ci
npm --prefix "$skill_root" run build
npm --prefix "$skill_root" run --silent cli -- help
```

Keep the complete checkout under the directory named `mui-mockup-engine`. The skill uses the neighboring engine, schemas, references, and lockfile. For project scope, set `skill_root` to a path under the consuming project's `.agents/skills/`. OpenCode also supports `~/.config/opencode/skills/` and the project's `.opencode/skills/`.

- **Codex** — Start a session and invoke `$mui-mockup-engine` or select it from the skill picker. [Codex skill discovery](https://learn.chatgpt.com/docs/build-skills)
- **OpenCode** — Start it in the consuming project. In OpenCode v2, mention `@mui-mockup-engine` in a prompt. You can also ask OpenCode to load the skill named `mui-mockup-engine` before describing the task. If it is missing, check the directory name, duplicate IDs, and skill permissions. [OpenCode skill discovery](https://opencode.ai/docs/skills/)

To update the checkout, use `git -C "$skill_root" pull --ff-only`, then rerun `npm ci` and `npm run build` through the same prefix. For a reproducible installation, check out a specific release ref once one exists.

## Provision and verify

```sh
npm --prefix "$skill_root" run typecheck
npm --prefix "$skill_root" test
npm --prefix "$skill_root" run format:check
```

For rendering, run `npx --no-install playwright install chromium` from the skill root. On Linux, install any required system browser libraries for your supported distribution. See the [Playwright browser guide](https://playwright.dev/docs/browsers). Rendering setup also installs workspace-local Vite. Allow writes to the checkout for dependencies/build, a workspace directory, and temporary staging. See [runtime setup](references/setup.md) and [rendering](references/rendering.md).

By default the CLI uses the checkout's ignored `workspaces/` directory. Set `MUI_WORKSPACES_DIR` to an absolute writable location to keep your work elsewhere, and use the same setting throughout a workflow. Back up that directory independently. Existing workspace source, render captures, and standalone exports are local user artifacts.

## Filesystem support

Symbolic links and filesystem junctions are unsupported for managed workspace paths, generated artifacts, and export destinations. Supply real files for theme, specification, and revision inputs. The engine creates no symbolic links or junctions, and Windows use requires neither Administrator privileges nor Developer Mode. Existing filesystem containment checks remain in effect.

Run `npm run test:restricted` to run the full offline suite with symbolic link and junction creation explicitly denied in the test processes.

## Distribution and licensing

The source checkout includes `engine/`, `schemas/`, `registry/`, `templates/`, `references/`, `tests/` and its synthetic fixtures, the skill, npm manifests, and development configuration. Local workspaces, generated demos, installed packages, caches, environment files, credentials, and machine configuration are excluded. Save exports outside the repository or under the ignored root `exports/`.

Review files before staging new releases. Git ignore rules apply to untracked files and do not remove previously tracked content. See the [third-party inventory](THIRD-PARTY.md) for locked packages and separately provisioned dependencies. This distribution does not declare an open-source license for the engine itself.
