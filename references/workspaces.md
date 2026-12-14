# Workspace dependencies

Build the CLI with `npm run build`. Invoke the compiled CLI directly or use `npm run --silent cli --` to keep npm's script banner out of JSON output.

```sh
npm run --silent cli -- help
npm run --silent cli -- resolve --mui 5
npm run --silent cli -- resolve --mui 7.3.0
npm run --silent cli -- resolve
npm run --silent cli -- init checkout --mui 7
npm run --silent cli -- list
npm run --silent cli -- inspect checkout
npm run --silent cli -- restore checkout
```

Commands emit JSON to stdout, and failures emit an error object with a code, message, and optional detail to stderr. Exit status 2 means invalid input or CLI usage. Exit status 1 covers other failures. Help emits plain text.

## Resolution policy

- A major such as `5` selects its highest published stable release by semantic version order. An exact version must be published and stable. `latest` and an omitted selector use the stable npm `latest` tag.
- The selected Core version stays fixed. Choose compatible stable versions in descending SemVer order, prioritizing Icons, React and React DOM, Emotion React and Styled, then the React type packages. React and React DOM must have identical versions. Both type packages must share the React runtime major and satisfy any peer ranges.
- Check declared peers between all direct packages, including optional peers when present, and filter direct candidates by their Node.js and npm engine ranges. npm handles the wider peer and transitive graph with strict peers and engines. A transitive conflict fails with npm's diagnostic. The engine does not search alternate direct pins after npm rejects the selected set.
- Render dependencies live in the mockup manifest, with React type packages in `devDependencies`. Every direct version is exact. npm pins transitive versions in the workspace lockfile. Resolve tests the proposal by creating a temporary lockfile and removes that directory afterward.
- An installable dependency set satisfies the current registry metadata and host toolchain. Renderer compatibility will be established by later phase tests. Future optional packages such as MUI X will use independent selectors and join peer validation with their own package metadata.

## Workspace lifecycle

The default workspace root is `workspaces/` relative to the invocation directory. Set `MUI_WORKSPACES_DIR` to choose another location. Use a root you control. Workspace names have at most 63 lowercase ASCII letters, digits, or hyphens, start with a letter or digit, and exclude reserved device names.

Initialization reserves a name, installs in a temporary project under the same root, and verifies outputs before renaming the staged project into place. Failed commands clean up staging. After an abrupt process termination, remove a leftover hidden `.init-<name>` directory once you verify that its initializer has stopped. The reservation coordinates other CLI initializers. Keep external writers out of the managed root during CLI operations.

Inspection reads workspace metadata and requires no registry access. Restoration checks stored pins and calls `npm ci` with the existing lockfile. npm replaces the installed modules during restore, so a failed restore can require a retry. Workspace installs disable package lifecycle scripts and use the configured npm registry and normal npm cache. Configure npm at the user level. Registry resolution generally needs network access. Restoration can run with `npm_config_offline=true` when the npm cache already contains the required packages.

New workspaces also contain a default `theme.json` and a generated `src/theme.ts`. See [workspace themes](themes.md) for theme operations and compatibility with older workspaces.

Rendering is provisioned separately with `render setup`. Setup adds an exact Vite development pin and may update transitive lockfile entries, so regenerate after provisioning. See [native browser rendering](rendering.md).

[Standalone export](export.md) verifies a separate npm graph in temporary storage. It preserves the source workspace package manifest, lockfile, and installed packages.

## Metadata

Each workspace contains `workspace.json`, `package.json`, `package-lock.json`, and installed `node_modules/`. The metadata schema version applies to the workspace record and is independent of future mockup specs. Example pins and timestamp below are illustrative.

```json
{
  "schemaVersion": 1,
  "id": "8e2b8ac5-8183-42e8-8817-c3f5fb350b08",
  "name": "checkout",
  "requestedMui": "7",
  "resolvedMui": "7.3.0",
  "dependencies": {
    "@mui/material": "7.3.0",
    "@mui/icons-material": "7.3.0",
    "react": "19.1.0",
    "react-dom": "19.1.0",
    "@emotion/react": "11.14.0",
    "@emotion/styled": "11.14.1",
    "@types/react": "19.1.2",
    "@types/react-dom": "19.1.0"
  },
  "nodeVersion": "v26.5.0",
  "npmVersion": "11.17.0",
  "createdAt": "2026-12-11T17:00:00.000Z"
}
```

## Verification

`npm test` runs offline with mocked npm and registry responses. `npm run test:integration` explicitly exercises MUI 5, MUI 7, and the current stable tag against the configured registry. It installs and restores each in a disposable root, checks exact installed versions and unchanged lockfiles, and cleans up on completion.

Verified on macOS arm64 with Node.js `26.5.0` and npm `11.17.0`. The registry checks installed and restored MUI `5.18.0`, `7.3.11`, and `9.6.0` (the `latest` tag at check time), all with React `19.3.1`. The sandbox required approval for registry access.
