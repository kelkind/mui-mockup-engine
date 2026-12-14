# Workspace themes

Each workspace owns its `theme.json`. It contains native MUI `ThemeOptions` fields and follows the engine's [theme schema v1](../schemas/theme.v1.json). The schema version lives in the schema identifier, so the options file can be passed directly to MUI. An empty object selects the installed version's default theme. The engine does not copy MUI's default values into the workspace.

See the [default](../tests/fixtures/themes/default.json), [light](../tests/fixtures/themes/light.json), and [dark](../tests/fixtures/themes/dark.json) fixtures. For example:

```json
{
  "palette": {
    "mode": "dark",
    "primary": { "main": "#91b7ff" }
  },
  "shape": { "borderRadius": 10 },
  "components": {
    "MuiButton": {
      "defaultProps": { "disableElevation": true },
      "styleOverrides": {
        "root": { "&:hover": { "textDecoration": "underline" } }
      }
    }
  }
}
```

## Supported configuration

| Field                            | Declarative input                                                                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `palette`, `typography`          | Native options objects. Palette mode is `light` or `dark`.                                                                                                                        |
| `spacing`                        | A number, string, or nonempty array of numbers or strings, subject to installed MUI types.                                                                                        |
| `shape`, `breakpoints`           | Nonnegative numeric radius, breakpoint values and step, and a breakpoint unit string.                                                                                             |
| `shadows`, `zIndex`, `direction` | A complete 25-string shadow array, integer z-index values, and `ltr` or `rtl`.                                                                                                    |
| `transitions`                    | Static easing strings and nonnegative duration values.                                                                                                                            |
| `components`                     | Serializable `defaultProps`, static `styleOverrides` objects with nested selectors, and static `variants` with props and style objects where installed declarations support them. |

JS and TS imports, callbacks, executable expressions, options and variants that require module augmentation, CSS variables configuration, multiple color schemes, external theme dependencies, and font downloading and installation are deferred. A font-family string can name a font supplied by the eventual application.

## Validation

1. **Structure.** Ajv checks the versioned schema and reports JSON Pointer paths. All objects and arrays are scanned for unsafe keys such as `__proto__`, `prototype`, and `constructor`, nonfinite numbers, and nesting beyond 64 levels. The schema leaves palette, typography, component props, and nested CSS intentionally open within the JSON subset. Installed declarations check version-specific names and value types. For duplicate JSON keys, standard JSON parsing retains the last value.
2. **Types.** The engine checks the exact generated module in memory using strict TypeScript, bundler-style module resolution, and the workspace-local MUI declarations. It verifies the installed package version against the workspace pin. Diagnostics identify the generated module's line and column and include the TypeScript message. Library declaration checking is skipped. TypeScript cannot detect every invalid CSS value, verify visual behavior, or rule out extra keys accepted by permissive MUI index signatures.
3. **Runtime.** A Node subprocess loads the installed native `createTheme` and passes the candidate as JSON on stdin. Construction exceptions are fatal. Warnings on stderr from successful construction are informational and returned on theme validation and mutation results. Failure to load or execute the validation environment is distinct from native rejection. Construction does not render components and cannot confirm style application, font availability, or browser behavior.

The CLI reports `THEME_STRUCTURE`, `THEME_TYPE`, `THEME_RUNTIME`, or `THEME_ENVIRONMENT` as appropriate. Changes require an intact local installation. Restore the workspace dependencies first if they are missing. Theme commands do not use the registry or install packages.

## Commands

```sh
npm run build
npm run --silent cli -- theme inspect checkout
npm run --silent cli -- theme validate checkout --file tests/fixtures/themes/light.json
npm run --silent cli -- theme apply checkout --file /path/to/theme.json
npm run --silent cli -- theme generate checkout
npm run --silent cli -- theme reset checkout
```

`validate` leaves workspace files untouched. `apply` accepts a user-selected JSON file from inside or outside the workspace and writes only to the workspace. `reset` applies `{}`. `generate` validates the stored JSON and replaces only the derived source. The generated source imports `createTheme` and `ThemeOptions` from `@mui/material/styles` and exports `themeOptions` and `theme`. Future React exports can include the module directly and pass `theme` to MUI's `ThemeProvider`. Generation preserves parsed property and array order, since the order of style entries can affect CSS. Whitespace in the input does not affect output.

Native validation runs a shell-free Node worker from the installed engine and resolves MUI from the workspace package manifest. Resolution and filesystem permission errors report the failing operation and path as theme environment errors. Configuration rejections from native MUI are theme runtime errors.

## Lifecycle and recovery

New workspaces validate and stage the default theme as part of initialization. For older workspaces, inspection reports `uninitialized` when both files are absent. Apply or reset explicitly initializes them. Validate can run before initialization, and generate requires existing authoritative JSON.

A writer reserves `.theme-write/`, validates the candidate, and stages both files on the workspace filesystem. It atomically replaces the derived source first and renames `theme.json` last as the commit point. If the JSON rename fails, it attempts to restore the previous source. The marker and deterministic source comparison let inspection report `pending` or `stale` instead of treating interrupted writes as current. This coordinates CLI writers in a managed workspace. Avoid editing the workspace concurrently from outside the CLI.

After interruption, verify that the writer has stopped, then remove its leftover `.theme-write/` directory. Run `theme generate` to recover from the currently authoritative JSON. If no JSON exists, use reset or apply. Keep `theme.json` when recovering. Edits to `src/theme.ts` are replaceable and never imported back into the configuration.

## Verification

`npm test` runs offline. `npm run test:themes:integration` installs real MUI packages in a disposable root and verifies theme behavior. On macOS arm64 with Node.js 26.5.0 and npm 11.17.0, the suite passed on MUI 5.18.0, 7.3.11, and 9.6.0, the stable npm tag at check time. The suite confirmed that `MuiButton.defaultProps.loading` is rejected by MUI 5 declarations and accepted by MUI 7 and 9. Registry access for those installations required sandbox approval.

## Agent workflow

Inspect the active theme. For a targeted palette, typography, or other supported update, read the authoritative theme JSON and merge only the requested changes into a separate candidate. If the native default is active, start with supported overrides for just the requested values. Validate and apply the candidate with the commands above. Treat explicit reset or full replacement as its own intent. For supplied JSON, preserve its choices. Explain rejected options rather than translating executable theme code.

A successful global theme edit changes the input for generation and can invalidate all captures. Generate once after requested theme and spec changes are accepted, then refresh the requested captures and any other captures the user needs current. Report the scope. Theme changes use the theme lifecycle and have no specification revision history.
