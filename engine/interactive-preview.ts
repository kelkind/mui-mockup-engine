import type { GeneratedScreen } from "./generation-manifest.ts";
import { navigationStates } from "./interactions.ts";
import type { Mockup } from "./mockup.ts";
import { orderedJson } from "./revision-json.ts";

export function navigationCases(
  document: Mockup,
  screens: readonly Pick<GeneratedScreen, "id" | "exportName">[],
  previewScenarios: boolean,
): string {
  const navigators = navigationStates(document);
  return screens
    .map(({ id, exportName }) => {
      const spec = document.screens.find((screen) => screen.id === id)!;
      const state =
        previewScenarios && spec.state?.length
          ? ` initialState={${(spec.scenarios ?? []).map(({ id, overrides }) => `scenario === ${JSON.stringify(id)} ? ${orderedJson(overrides)} : `).join("")}undefined}`
          : "";
      const nav = navigators.has(id) ? " onNavigate={onNavigate}" : "";
      return `    case ${JSON.stringify(id)}: return <${exportName}${state}${nav} />;`;
    })
    .join("\n");
}

export function navigationState(
  initialScreen: string,
  previewScenarios: boolean,
): string {
  return `const [view, setView] = useState({ id: ${initialScreen}, ${previewScenarios ? "scenario: startScenario, " : ""}mount: 0 });
  const navigate = (id: string) => {
    if (!available.has(id)) return;
    setView((previous) => ({ id, ${previewScenarios ? "scenario: undefined, " : ""}mount: previous.mount + 1 }));
  };`;
}

export function interactivePreviewEntry(
  document: Mockup,
  screens: readonly Pick<GeneratedScreen, "id" | "exportName">[],
): string {
  const cases = navigationCases(document, screens, true);
  const ids = screens.map(({ id }) => id);
  return `import { useState, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { CssBaseline, ThemeProvider } from "@mui/material";
import { ${screens.map(({ exportName }) => exportName).join(", ")} } from "./generated/index";
import { theme } from "./theme";

const query = new URLSearchParams(window.location.search);
const startScreen = query.get("screen") ?? ${JSON.stringify(ids[0])};
const startScenario = query.get("scenario") ?? undefined;
const available = new Set(${JSON.stringify(ids)});
const scenarios = new Map<string, string[]>(${JSON.stringify(
    screens.map(({ id }) => [
      id,
      (
        document.screens.find((screen) => screen.id === id)?.scenarios ?? []
      ).map((scenario) => scenario.id),
    ]),
  )});
const root = document.getElementById("root");
if (!root || !available.has(startScreen) || (startScenario !== undefined && !scenarios.get(startScreen)?.includes(startScenario))) {
  throw new Error("Requested screen or scenario is unavailable");
}

function Mounted({ id, scenario }: { id: string; scenario?: string }) {
  useLayoutEffect(() => {
    document.documentElement.dataset.mockupReady = id;
    document.documentElement.dataset.mockupScenario = scenario ?? "";
  }, [id, scenario]);
  return null;
}

function Screen({ id, scenario, onNavigate }: { id: string; scenario?: string; onNavigate: (id: string) => void }) {
  switch (id) {
${cases}
    default: throw new Error("Requested screen is unavailable");
  }
}

function Prototype() {
  ${navigationState("startScreen", true)}
  return <>
    <Screen key={view.mount} id={view.id} scenario={view.scenario} onNavigate={navigate} />
    <Mounted id={view.id} scenario={view.scenario} />
  </>;
}

createRoot(root).render(<ThemeProvider theme={theme}><CssBaseline /><Prototype /></ThemeProvider>);
`;
}
