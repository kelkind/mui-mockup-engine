# Native browser rendering

Render from current generated React source and the workspace theme. The specification and theme JSON remain authoritative. Render output lives in the workspace's engine-owned `renders/` directory.

```sh
npm run build
npm run --silent cli -- render setup demo
npx --no-install playwright install chromium
npm run --silent cli -- generate demo
npm run --silent cli -- render demo
npm run --silent cli -- render demo --screen employees --full-page
npm run --silent cli -- render demo --screen employees --no-instrument
npm run --silent cli -- render inspect demo
npm run --silent cli -- preview demo --screen employees
```

Run the browser installation command only if setup reports that Chromium is missing. A workspace needs an accepted spec and current theme. The preview command prints one JSON line with the loopback URL when ready. It runs in the foreground until SIGINT or SIGTERM and closes the server on termination. Browser errors and Vite startup failures use structured error output. Automated capture includes diagnostic summaries in its JSON result and details in per-screen metadata. The render commands never install dependencies or regenerate source.

## Provisioning and isolation

`render setup` pins Vite 8.4.2 in the workspace's development dependencies. The engine pins Playwright 1.62.1, which uses its shared Chromium cache. Vite works with the verified Node.js 26.5.0 environment and the three tested workspace package sets. Use the engine's Playwright CLI to install its exact Chromium revision.

Setup copies the existing package and lock manifests into `.render-setup/candidate/`, seeds npm with the previous lockfile, resolves the added Vite dependency using strict peer and engine checks, and runs `npm ci` in staging. Original direct pins must match the workspace metadata and the result. Existing transitive resolutions are kept where npm can reuse them. Setup reports every original transitive lockfile path whose version, tarball, or integrity changed. The live checks each reported one such path and preserved all eight original direct pins. The updated package manifest and lockfile make existing generation stale. Run generation explicitly after setup.

The preview copies the verified generated modules and the current native theme into a disposable `.preview-*` snapshot in the workspace. It builds there using the workspace’s Vite and local React/MUI packages. Because the snapshot is a child of the workspace, module resolution reaches the workspace’s own `node_modules` without creating a symbolic link or junction. The server serves only the isolated build output. The preview entry uses one ThemeProvider and one CssBaseline for the selected stable screen ID, with a single React mount container and no visible controls. The snapshot includes no workspace config, environment file, public directory, or user plugins. The Vite worker has a bounded startup, uses an OS-assigned port on IPv4 loopback, and serves only the isolated build output. The engine stops the worker and removes the snapshot on exit. An uncatchable kill can leave an inert snapshot directory for manual cleanup once the worker has stopped.

## Capture and readiness

Each screen gets a fresh Chromium context with its exact viewport, device scale 1, locale `en-US`, timezone `UTC`, light browser color-scheme preference, reduced motion, and service workers blocked. The browser preference is fixed independently of the authoritative MUI palette. Screenshots are PNG. Viewport capture is the default. Full-page capture may include pixels beyond the viewport when the document scrolls horizontally or vertically. Playwright disables screenshot animations and hides the caret.

The preview marks the requested screen after the React layout commit. Capture waits for that exact marker, document fonts and eager image readiness, and successive animation frames at the initial scroll position. Chromium captures portal content in the same page. Readiness, navigation, startup, and capture are bounded. Fonts come from the installed environment. No arbitrary workspace asset paths are served. Only the isolated build output is available locally. External image, font, and script URLs are blocked by capture routing and the preview Content Security Policy. Inline image data produced by trusted package styles can be handled by Chromium without a network request. User-supplied local images and font provisioning are deferred.

## Diagnostics and geometry

- Fatal failures include startup, document or script loading failures, an unmounted screen, timeouts, uncaught page errors, otherwise unclassified console errors, and invalid screenshot dimensions. A fatal failure prevents the entire requested artifact transaction from publishing.
- Blocked remote resources, missing or unresolved images, recognized React/MUI warnings, and horizontal or vertical document overflow are advisory. A table scroller or modal can be intentional. Production bundles can omit development-only warnings.
- Diagnostics normalize the ephemeral preview origin and omit timestamps. Per-screen metadata includes resource details and any available component geometry.

Instrumentation is enabled for automated rendering and can be disabled with `--no-instrument`. The shared emitter adds `data-mockup-id` only to a curated set of components in the temporary preview variant. TypeScript checks that variant. The clean generated modules remain unchanged. The browser searches the whole document, including portals, and records all matches with viewport-relative rectangles, visibility, and whether a match is outside a measurable spec parent. `unmapped` means the component was excluded, unmounted, or did not forward the attribute. Geometry represents tagged DOM elements and can miss a component's internal elements, clipping, or occlusion. It is unsuitable as a complete visual or accessibility inspection. Real checks verified table and icon attribution and byte-identical representative screenshots with instrumentation enabled and disabled.

## Artifacts, freshness, and recovery

Each captured ID has `renders/screens/screen-<id>.png` and `renders/screens/screen-<id>.metadata.json`. The versioned `renders/manifest.json` records the generated source and theme identities, lockfile digest, viewport, browser and Playwright versions, OS release and architecture, capture settings, per-screen file SHA-256 hashes, and diagnostic summaries. The manifest checksum protects against accidental changes in the same way as the generation manifest. It does not authenticate the workspace. This excerpt omits full hashes and environment details.

```json
{
  "schemaVersion": 1,
  "screens": [
    {
      "id": "employees",
      "viewport": { "width": 1280, "height": 800 },
      "mode": "viewport",
      "instrumented": true,
      "screenshot": {
        "file": "screens/screen-employees.png",
        "hash": "<sha256>",
        "width": 1280,
        "height": 800
      },
      "metadata": {
        "file": "screens/screen-employees.metadata.json",
        "hash": "<sha256>"
      },
      "diagnostics": { "warnings": 0, "codes": [] }
    }
  ],
  "integrity": "<sha256>"
}
```

Inspection validates ownership and file hashes, reports missing or modified files and untracked entries, and checks the current generated input. Freshness uses the screen module and viewport, theme and lockfile, environment, screenshot mode, and spec node tree when instrumented. After an [accepted revision](revisions.md) and explicit source regeneration, unrelated screens can remain current if their effective inputs match. If generation is itself stale or pending, inspection conservatively marks existing renders stale. Theme, lockfile, and environment changes can stale multiple screens.

The engine stages captures under `.render-write/candidate/`, retains untouched screen records and files, rechecks inputs, then swaps the tree into place. It retains `previous/` during the swap, rechecks inputs afterward, and rolls back on detected failure. A pending marker prevents treating an interrupted output as current. Modified or untracked output is never deleted implicitly. Move unexpected files aside, or move a modified tracked file aside and render its screen to replace the missing artifact.

After interruption, confirm the writer and any child workers have stopped. Preserve the stage. If `.render-write/previous/` exists, move current output aside and restore that backup to `renders/`. Move the stage out of the workspace before retrying. For an interrupted setup, restore backed-up package and lock files from `.render-setup/previous/` where present, preserving any partial published files elsewhere. Move the setup stage aside and run `restore` to rebuild modules from the recovered lockfile. For an interrupted `restore`, verify npm stopped, move the empty `.workspace-restore/` marker aside, and rerun restore. Transactions coordinate engine writers and do not guarantee durability after power loss.

## Verification and limitations

Run `npm test` for offline tests with browser doubles and `npm run test:rendering:integration` for real packages and Chromium. Set `MUI_KEEP_RENDER_DEMOS=1` to retain two optional screenshots in the ignored local directory `artifacts/rendering-demo/`. The live suite tested MUI 5.18.0, 7.3.11, and 9.6.0 with Chromium 151.0.7922.34. It verified native table and dialog markup, icon geometry, actual theme colors, resource blocking, per-screen replacement, and repeatability in the same environment. Registry provisioning and Chromium launch in the sandbox required approval.

Pixel output can change with OS, browser, fonts, graphics configuration, native package versions, and layouts that depend on asynchronous resources. The checked environment used macOS arm64, Node.js 26.5.0, and npm 11.17.0. The preview supports [v2 stateful prototypes and named scenarios](interactions.md). Browser selection overlays and application workflow services remain deferred.

## Agent workflow

Use generation inspection if freshness is uncertain. Capture the requested screen or scenario by its stable ID. Run render inspection to distinguish current captures from stale, missing, or modified output. For a live preview, start the foreground command in a session capable of keeping it alive, read its loopback URL, and open or share that URL as requested. Stop it with SIGINT or SIGTERM when done. Expect it to close when its session ends.

Read structured diagnostics first. Fatal errors block publication. For warnings such as overflow, verify whether the layout is intentional. Inspect the actual screenshot when available for clipping, alignment, spacing, legibility, hierarchy, theme consistency, missing resources, requested content, and the requested state. Use stable IDs and partial geometry to locate changes. If image inspection is unavailable, report that and distinguish it from successful capture.

Make at most two automatic review-and-correction cycles by default, unless the user requests more. Use targeted accepted revisions, generation, and focused captures. Report unresolved findings without guessing or assigning an automated design score.
