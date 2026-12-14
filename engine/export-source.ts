import { createRequire } from "node:module";
import { basename } from "node:path";
import { format } from "prettier";
import type { GeneratedScreen } from "./generation-manifest.ts";
import { navigationCases, navigationState } from "./interactive-preview.ts";
import { navigationTargets } from "./interactions.ts";
import type { Mockup } from "./mockup.ts";
import type { RenderSnapshot } from "./preview.ts";
import { viteVersion } from "./render-config.ts";
import { packages, type Dependencies } from "./resolution.ts";

export type ExportMode = "application" | "components";
export const exportVersion = "native-handoff-v1";
export const typescriptVersion: string = createRequire(import.meta.url)(
  "typescript/package.json",
).version;
export const exportNode = "^20.19.0 || >=22.12.0";

export function exportJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

export function exportPackage(id: string, pins: Dependencies) {
  const versions = Object.fromEntries(
    packages.map((name) => [name, pins[name]]),
  );
  const {
    "@types/react": reactTypes,
    "@types/react-dom": domTypes,
    ...runtime
  } = versions;
  return {
    name: `mockup-${id}`,
    version: "0.1.0",
    private: true,
    type: "module",
    engines: { node: exportNode },
    scripts: { dev: "vite", build: "vite build", typecheck: "tsc --noEmit" },
    dependencies: runtime,
    devDependencies: {
      "@types/react": reactTypes,
      "@types/react-dom": domTypes,
      typescript: typescriptVersion,
      vite: viteVersion,
    },
  };
}

export function applicationShell(
  document: Mockup,
  screens: readonly GeneratedScreen[],
  entry: GeneratedScreen,
) {
  const navigates = navigationTargets(document).size > 0;
  const imports = navigates
    ? screens.map(({ exportName }) => exportName).join(", ")
    : entry.exportName;
  const shell = navigates
    ? `
const available = new Set(${JSON.stringify(screens.map(({ id }) => id))});

function Screen({ id, onNavigate }: { id: string; onNavigate: (id: string) => void }) {
  switch (id) {
${navigationCases(document, screens, false)}
    default: throw new Error("Screen is unavailable");
  }
}

function Prototype() {
  ${navigationState(JSON.stringify(entry.id), false)}
  return <Screen key={view.mount} id={view.id} onNavigate={navigate} />;
}
`
    : "";
  return `${navigates ? 'import { useState } from "react";\n' : ""}import { CssBaseline, ThemeProvider } from "@mui/material";
import { ${imports} } from "./screens";
import { theme } from "./theme";
${shell}
export function App() {
  return <ThemeProvider theme={theme}>
    <CssBaseline />
    ${navigates ? "<Prototype />" : `<${entry.exportName} />`}
  </ThemeProvider>;
}
`;
}

const main = `import { createRoot } from "react-dom/client";
import { App } from "./App";

const container = document.getElementById("root");
if (!container) throw new Error("Missing application root");
createRoot(container).render(<App />);
`;

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>MUI mockup application</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;

const vite = `import { defineConfig } from "vite";

export default defineConfig({
  server: { host: "127.0.0.1" },
  oxc: { jsx: { runtime: "automatic" } },
});
`;

export const typeConfig = exportJson({
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    jsx: "react-jsx",
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  },
  include: ["src", "vite.config.ts"],
});

async function tsx(source: string) {
  return format(source, { parser: "typescript", endOfLine: "lf" });
}

function screenIndex(screens: readonly GeneratedScreen[], folder: string) {
  return (
    screens
      .map(
        ({ exportName, file }) =>
          `export { ${exportName} } from "${folder}/${basename(file, ".tsx")}";`,
      )
      .join("\n") + "\n"
  );
}

export function componentContracts(
  document: Mockup,
  screens: readonly GeneratedScreen[],
) {
  const targets = navigationTargets(document);
  return screens.map((screen) => {
    const spec = document.screens.find(({ id }) => id === screen.id)!;
    const destinations = targets.get(screen.id) ?? [];
    return {
      id: screen.id,
      exportName: screen.exportName,
      source: "src/" + screen.file,
      initialState: (spec.state ?? []).map(({ id, type, initial }) => ({
        id,
        type,
        initial,
      })),
      navigation: destinations.length
        ? {
            callback: "onNavigate",
            type: "(screenId: string) => void",
            requiredForNavigation: true,
            targets: destinations,
          }
        : null,
    };
  });
}

type Contracts = ReturnType<typeof componentContracts>;

function applicationReadme(snapshot: RenderSnapshot, entry: GeneratedScreen) {
  return `# Standalone React/MUI prototype

This application is an independently editable export of a mockup. Its screens model local, simulated UI workflows. Application services, security controls, persistence, and accessibility verification belong to the consuming project.

## Run locally

Use Node.js 20.19+ on the 20.x line, or Node.js 22.12 or newer. Use an npm release that reads lockfile v3. The export workflow verifies installation using npm 11.

\`\`\`sh
npm ci
npm run dev
npm run typecheck
npm run build
\`\`\`

Vite's development server listens on loopback. The production build is written to \`dist/\`. Native MUI Core is pinned to ${snapshot.pins["@mui/material"]}.

## Screens and source

The entry screen is \`${entry.id}\`. Included screen IDs are ${snapshot.manifest.screens.map(({ id }) => `\`${id}\``).join(", ")}.

- \`src/screens/\` contains the screen modules and their named exports.
- \`src/App.tsx\` mounts the entry screen, applies the theme, and handles declared navigation where present.
- \`src/theme.ts\` is the native MUI theme. Customize the options there.

Screens use their ordinary initial values. Declared navigation remounts the destination and resets its local state. A developer can pass a typed \`initialState\` override to stateful screen components. Exported source is developer-owned. Changes stay in this project.
`;
}

function componentsReadme(contracts: Contracts, pins: Dependencies) {
  const first = contracts[0];
  const nav = first.navigation ? ` onNavigate={navigateInHost}` : "";
  const host = first.navigation
    ? `
Provide your host's typed navigation callback. For example, a host with a destination map can use:

\`\`\`tsx
const navigateInHost = (screenId: string) => {
  const destination = hostDestinations.get(screenId);
  if (!destination) throw new Error(\`Unmapped prototype destination: \${screenId}\`);
  hostRouter.navigate(destination);
};
\`\`\`
`
    : "";
  return `# React/MUI screen components

Copy \`src/\` into your React/TypeScript application, preserving its relative layout. Use the exact requirements in \`dependencies.json\` or independently verify compatibility if your host uses different versions. The validated MUI Core version is ${pins["@mui/material"]}. This export carries source files, so the host TypeScript configuration must support TSX and the automatic JSX runtime.

## Integration

Import screens and the native theme from the source index. Apply the theme once in your host. CssBaseline is useful when the surrounding app does not already apply it.

\`\`\`tsx
import { CssBaseline, ThemeProvider } from "@mui/material";
import { ${first.exportName}, theme } from "./mockup/src";

export function MockupScreen() {
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <${first.exportName}${nav} />
    </ThemeProvider>
  );
}
\`\`\`
${host}
## Screen contracts

${contracts
  .map(
    (screen) =>
      `- \`${screen.exportName}\` (${screen.id})${screen.initialState.length ? " accepts optional typed \`initialState\` overrides reflected in the source and dependency manifest" : ""}.${
        screen.navigation
          ? ` Connect \`onNavigate: (screenId: string) => void\` to the host to enable its actions. Logical destinations: ${screen.navigation.targets.map((id) => `\`${id}\``).join(", ")}.`
          : ""
      }`,
  )
  .join("\n")}

A logical destination need not be an included screen module. The host owns the route map and controls remounting. These screens preserve the mockup's supported local interactions and theme. Real backend operations, persistence, authentication, and accessibility verification belong to the consuming project. This source is independently editable, and changes stay in the consuming project.
`;
}

export async function prepareExportSource(
  snapshot: RenderSnapshot,
  screens: GeneratedScreen[],
  mode: ExportMode,
  entry: GeneratedScreen,
) {
  const files = new Map<string, string>([
    ["src/theme.ts", snapshot.themeSource],
    ["tsconfig.json", typeConfig],
  ]);
  for (const screen of screens)
    files.set("src/" + screen.file, snapshot.sources.get(screen.file)!);
  const contracts = componentContracts(snapshot.document, screens);
  const manifest = exportPackage(snapshot.document.id, snapshot.pins);
  if (mode === "application") {
    files.set("package.json", exportJson(manifest));
    files.set("index.html", html);
    files.set("vite.config.ts", await tsx(vite));
    files.set("src/main.tsx", await tsx(main));
    files.set(
      "src/App.tsx",
      await tsx(applicationShell(snapshot.document, screens, entry)),
    );
    files.set("src/screens/index.ts", await tsx(screenIndex(screens, ".")));
    files.set("README.md", applicationReadme(snapshot, entry));
  } else {
    files.set(
      "src/index.ts",
      await tsx(
        screenIndex(screens, "./screens") +
          'export { theme, themeOptions } from "./theme";\n',
      ),
    );
    files.set("README.md", componentsReadme(contracts, snapshot.pins));
  }
  return { files, manifest, contracts };
}

export async function componentHarness(contract: Contracts[number]) {
  const navigation = contract.navigation !== null;
  const app = `${navigation ? 'import { useState } from "react";\n' : ""}import { CssBaseline, ThemeProvider } from "@mui/material";
import { theme, ${contract.exportName} } from "./index";

export function App() {
  ${navigation ? 'const [destination, navigate] = useState("");' : ""}
  return <ThemeProvider theme={theme}><CssBaseline />
    <${contract.exportName}${navigation ? " onNavigate={navigate}" : ""} />
    ${navigation ? '<output aria-label="Host destination">{destination}</output>' : ""}
  </ThemeProvider>;
}
`;
  return new Map([
    ["index.html", html],
    ["vite.config.ts", await tsx(vite)],
    ["src/main.tsx", await tsx(main)],
    ["src/App.tsx", await tsx(app)],
  ]);
}
