import { behaviorFor } from "../registry/behavior.ts";
import type {
  Action,
  EventName,
  StateType,
  VisibilityCondition,
} from "./interaction-types.ts";
import type { JsonValue } from "./json-validation.ts";
import type { MockupScreen } from "./mockup.ts";
import { orderedJson } from "./revision-json.ts";

const ref = (id: string, name = "screenState") =>
  `${name}[${JSON.stringify(id)}]`;
const literal = (value: JsonValue) => orderedJson(value);

export function screenBinding(state: string): string {
  return ref(state);
}

export function conditionSource(condition: VisibilityCondition): string {
  return condition.equals === undefined
    ? ref(condition.state)
    : `${ref(condition.state)} === ${literal(condition.equals)}`;
}

export function interactionHandler(
  component: string,
  name: EventName,
  actions: Action[],
  sliderType?: StateType,
): string {
  const capability = behaviorFor(component)?.events[name];
  if (!capability) throw new Error(`No event emitter for ${component}.${name}`);
  const value = actions.some(({ action }) => action === "setFromEvent")
    ? capability.value
    : undefined;
  let parameters = "";
  let capture = "";
  switch (value?.adapter) {
    case "input":
      parameters = "event";
      capture = "const eventValue = event.target.value;";
      break;
    case "checked":
      parameters = "event";
      capture = "const eventValue = event.target.checked;";
      break;
    case "select":
      parameters = "event";
      capture = "const eventValue = String(event.target.value);";
      break;
    case "argument":
      parameters = "_event, eventValue";
      break;
    case "tab":
      parameters = "_event, eventValue";
      capture = 'if (typeof eventValue !== "string") return;';
      break;
    case "slider":
      parameters = "_event, eventValue";
      capture =
        sliderType === "number[]"
          ? "if (!Array.isArray(eventValue) || !eventValue.every(Number.isFinite)) return;"
          : 'if (typeof eventValue !== "number" || !Number.isFinite(eventValue)) return;';
      break;
    case "rows":
      parameters = "event";
      capture =
        "const eventValue = Number(event.target.value); if (!Number.isInteger(eventValue) || eventValue === 0 || eventValue < -1) return;";
      break;
  }
  const updates = actions.flatMap((action) => {
    switch (action.action) {
      case "setState":
        return [
          `${ref(action.target, "nextState")} = ${literal(action.value)};`,
        ];
      case "setFromEvent":
        return [`${ref(action.target, "nextState")} = eventValue;`];
      case "toggleState":
        return [
          `${ref(action.target, "nextState")} = !${ref(action.target, "nextState")};`,
        ];
      case "resetState":
        return action.targets.map(
          (target) =>
            `${ref(target, "nextState")} = ${ref(target, "mountState")};`,
        );
      case "navigate":
        return [];
    }
  });
  const navigation = actions.find((action) => action.action === "navigate");
  return `(${parameters}) => { ${capture} ${
    updates.length
      ? `setScreenState((previousState) => { const nextState = { ...previousState }; ${updates.join(" ")} return nextState; });`
      : ""
  }
    ${navigation ? `onNavigate?.(${JSON.stringify(navigation.screen)});` : ""} }`;
}

export function screenBehaviorSource(
  screen: MockupScreen,
  navigates: boolean,
  resets: boolean,
) {
  const hasState = Boolean(screen.state?.length);
  const hasProps = hasState || navigates;
  function tsType(type: string) {
    return type.startsWith("nullable-")
      ? type.slice("nullable-".length) + " | null"
      : type;
  }
  const imports = hasState ? 'import { useState } from "react";\n' : "";
  const declarations = [
    hasState
      ? `interface ScreenState {\n${screen.state!.map(({ id, type }) => `  ${JSON.stringify(id)}: ${tsType(type)};`).join("\n")}\n}
const defaults: ScreenState = ${literal(Object.fromEntries(screen.state!.map(({ id, initial }) => [id, initial])))};\n`
      : "",
    hasProps
      ? `interface ScreenProps { ${hasState ? "initialState?: Partial<ScreenState>;" : ""} ${navigates ? "onNavigate?: (screenId: string) => void;" : ""} }\n`
      : "",
  ].join("");
  const parameters = hasProps
    ? `{ ${[hasState ? "initialState" : "", navigates ? "onNavigate" : ""].filter(Boolean).join(", ")} }: ScreenProps = {}`
    : "";
  const setup = hasState
    ? resets
      ? "  const [mountState] = useState<ScreenState>(() => ({ ...defaults, ...initialState }));\n  const [screenState, setScreenState] = useState<ScreenState>(() => mountState);\n"
      : "  const [screenState, setScreenState] = useState<ScreenState>(() => ({ ...defaults, ...initialState }));\n"
    : "";
  return { imports, declarations, parameters, setup };
}
