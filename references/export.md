# Standalone React/MUI export

Export is a one-way developer handoff. It copies verified generated screens and the native workspace theme into a new destination. The exported files are independently editable. Changes in the export stay there and never update the accepted specification.

## Commands

```sh
npm run --silent cli -- export preview demo
npm run --silent cli -- export demo --output /path/to/new-app
npm run --silent cli -- export demo --mode application --entry-screen summary --output /path/to/new-summary-app
npm run --silent cli -- export preview demo --mode components --screen invitations
npm run --silent cli -- export demo --mode components --output /path/to/new-screen-source
npm run --silent cli -- export demo --mode components --screen invitations --output /path/to/new-invitation-source
```

Application mode defaults to the first declared screen and includes all screens. Component mode includes all screens by default and accepts an optional single screen ID. Export preview is read-only. It reports eligible source, screen contracts, output paths, pins, and the remaining independent verification requirements. It performs no npm install or package resolution.

## Prerequisites and validation

Export needs an accepted revision, a matching native theme, and a current unmodified generation. Use `spec create` for new workspaces or `revision init` to adopt a legacy specification. Use `generation inspect` to diagnose stale, missing, or modified generation. Export can proceed without screenshots and without rendering setup in the source workspace. Existing direct workspace pins and both workspace package files are preserved.

A write validates in an independent OS temporary directory with no ancestor `node_modules`. It audits imports, resolves a matching npm lockfile, installs from that lock with strict peer and engine checks, verifies the installed direct pins, and runs the temporary project's own TypeScript and Vite tools. The type checker uses strict mode and checks the same published source bytes. As in the workspace, library declaration checking is skipped. Component mode builds a temporary consuming React harness with a real navigation callback where applicable. Its app shell, node_modules, and build output stay in the temporary directory.

The result reports source checks, independent dependency installation, type checking, and production build separately. Browser checks are optional and run through the integration suite. An export command reports browser verification as `not-run`. Unsupported local asset paths and external media or style resource references fail export with their JSON locations. Phase 9 carries native theme options and inline component code, with no user asset bundler.

## Application layout

```text
new-app/
  package.json
  package-lock.json
  tsconfig.json
  vite.config.ts
  index.html
  README.md
  export-provenance.json
  src/
    main.tsx
    App.tsx
    theme.ts
    screens/
      index.ts
      screen-invitations.tsx
      screen-summary.tsx
```

Run `npm ci`, `npm run dev`, `npm run typecheck`, and `npm run build` from the output directory. The Vite development server listens on loopback. The app applies one native ThemeProvider and CssBaseline. It uses the same screen dispatch and remount behavior as the mockup preview. Declared navigation preserves destination IDs and resets local state on remount. There are no visible engine controls, scenario selectors, or browser identity tags. The app opens in ordinary initial state. A developer can customize the native theme and pass typed initial-state overrides directly to stateful components.

## Component layout

```text
new-invitation-source/
  dependencies.json
  tsconfig.json
  README.md
  export-provenance.json
  src/
    index.ts
    theme.ts
    screens/
      screen-invitations.tsx
```

Copy the source into a host TypeScript React application. Use the versions and peer ranges in `dependencies.json`, or verify the host's own dependency set. The source index exports each selected screen and the native theme. Apply ThemeProvider once in the host. Each stateful screen accepts its original typed `initialState` interface. For a screen with navigation actions, connect its typed `onNavigate: (screenId: string) => void` callback to the host. The callback is part of its original component interface and is required for the navigation behavior. The dependency manifest and README list the logical target IDs separately from included modules. A one-screen export does not pull in its navigation destinations or impose a router.

```tsx
import { ThemeProvider } from "@mui/material";
import { InvitationsScreen, theme } from "./mockup";

export function InviteRoute({
  navigateToScreen,
}: {
  navigateToScreen: (screenId: string) => void;
}) {
  return (
    <ThemeProvider theme={theme}>
      <InvitationsScreen
        initialState={{ email: "developer@example.test" }}
        onNavigate={navigateToScreen}
      />
    </ThemeProvider>
  );
}
```

## Dependencies and portability

Application mode retains the six native runtime pins and two React type pins from the source workspace. It adds the engine's pinned TypeScript toolchain and the approved Vite pin. npm derives the application lockfile from the workspace lockfile with standard package-lock-only resolution, then installs it using `npm ci` in staging. Exact direct pins and matching root declarations are verified. Existing transitive resolutions seed npm's resolver, and the result reports changed resolution paths. The standalone graph contains no mockup-engine, Ajv, Playwright, or revision tooling. Exports contain no node_modules, build artifacts, symlinks, or dependency on the original workspace.

A real write may need the registry even if the source workspace already has packages installed, because validation installs the separate export graph. Fully cached environments can use `npm_config_offline=true`. A dependency or verification failure stops publication. Source, configuration, and provenance are deterministic for the same inputs and export options. npm lockfile bytes and optional transitive resolutions can differ with npm versions or registry metadata. Provenance records the accepted revision and input hashes separately from runtime code.

## Destination safety

Use a new path with an existing parent, outside managed workspaces and engine-owned directories. Paths cannot traverse parent segments or symlinked directories. If the operating system exposes a temporary directory through an alias such as macOS /tmp, resolve the existing parent with `pwd -P` before supplying the output path. The engine runs all required verification before reserving the destination exclusively. It publishes an explicit set of verified files and rechecks workspace identities before declaring success. Existing destinations are protected, with no replacement flag. A failed publication only cleans up its own verified entries. If interrupted, a partial directory may retain `.export-pending`. Once the writer has stopped, preserve or move it aside and choose a fresh destination. There is no implicit cleanup of untracked files.

These exports are prototype-ready source for simulated local workflows. Integration with application services, security controls, persistence, and accessibility verification belongs to the developer. The skill uses export preview when needed to explain these requirements before the user selects a destination.

## Verification

Run `npm test` offline. The registry-backed `npm run test:export:integration` suite passed with MUI 5.18.0, 7.3.11, and 9.6.0 on macOS arm64, Node.js 26.5.0, npm 11.17.0, and Chromium 151.0.7922.34. It relocated each app, hid its workspace, installed and built the relocated code, tested browser workflows and an independent consuming app, and matched the initial screenshot pixel for pixel in the same environment. The suite also built a static v1 export from a workspace without rendering setup. Registry and Chromium access required sandbox approval. Temporary outputs and browsers were cleaned up.

## Agent workflow

Determine whether the user wants a standalone app or component source, and resolve the screen or entry screen and a new destination. Use export preview when eligibility, selected screens, or dependency requirements are uncertain. If generation or theme is stale, explain the relevant lifecycle step and complete it when authorized by the export request. Keep read-only preview requests read-only.

Run the write only for a requested export, with an explicit destination. Report mode, included screens, pinned versions, completed validation, and the output location. For component handoff, note theme and callback integration. Generated source is prototype-ready, developer-owned, and independently editable. The engine provides no reverse import.
