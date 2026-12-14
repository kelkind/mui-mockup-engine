import { behaviorFor } from "../registry/behavior.ts";
import type { EventName, StateType, StateValue } from "./interaction-types.ts";
import { at, type JsonValue } from "./json-validation.ts";
import {
  mockupNodes,
  SpecError,
  type Mockup,
  type MockupScreen,
  type SpecDiagnostic,
} from "./mockup.ts";
import { CommandError } from "./npm.ts";

export function stateValueMatches(type: StateType, value: StateValue): boolean {
  const matches = (kind: string, item: unknown) =>
    typeof item === kind && (kind !== "number" || Number.isFinite(item));
  if (type.endsWith("[]"))
    return (
      Array.isArray(value) &&
      value.every((item) => matches(type.slice(0, -2), item))
    );
  if (type.startsWith("nullable-") && value === null) return true;
  return matches(type.replace("nullable-", ""), value);
}

export function navigationTargets(document: Mockup): Map<string, string[]> {
  const targets = new Map<string, Set<string>>();
  for (const { node, path } of mockupNodes(document)) {
    const id = document.screens[Number(path.split("/")[2])].id;
    for (const action of Object.values(node.events ?? {}).flat()) {
      if (action.action !== "navigate") continue;
      const screen = targets.get(id) ?? new Set<string>();
      screen.add(action.screen);
      targets.set(id, screen);
    }
  }
  return new Map([...targets].map(([id, values]) => [id, [...values].sort()]));
}

export function navigationStates(document: Mockup): Set<string> {
  return new Set(navigationTargets(document).keys());
}

export function selectedScenario(screen: MockupScreen, scenario?: string) {
  if (scenario === undefined) return undefined;
  const found = screen.scenarios?.find(({ id }) => id === scenario);
  if (!found)
    throw new CommandError(
      "RENDER_SCENARIO",
      `Unknown scenario "${scenario}" for screen "${screen.id}".`,
    );
  return found;
}

export function initialScreenState(screen: MockupScreen, scenario?: string) {
  const overrides = selectedScenario(screen, scenario)?.overrides;
  return Object.fromEntries(
    (screen.state ?? []).map(({ id, initial }) => [
      id,
      overrides && Object.hasOwn(overrides, id) ? overrides[id] : initial,
    ]),
  );
}

const controlledDefaults: Record<string, string> = {
  value: "defaultValue",
  checked: "defaultChecked",
  expanded: "defaultExpanded",
};

function containsFileType(value: JsonValue | undefined): boolean {
  return (
    value !== undefined &&
    value !== null &&
    typeof value === "object" &&
    Object.entries(value).some(
      ([key, member]) =>
        (key.toLowerCase() === "type" &&
          typeof member === "string" &&
          member.toLowerCase() === "file") ||
        containsFileType(member),
    )
  );
}

export function validateInteractions(document: Mockup) {
  if (document.schemaVersion === 1) return;
  const diagnostics: SpecDiagnostic[] = [];
  const indexes = new Map(document.screens.map((screen, i) => [screen.id, i]));
  const states = document.screens.map((screen, index) => {
    const path = `/screens/${index}`;
    const definitions = new Map<string, StateType>();
    (screen.state ?? []).forEach((definition, i) => {
      if (definitions.has(definition.id))
        diagnostics.push({
          path: `${path}/state/${i}/id`,
          screenId: screen.id,
          message: `Duplicate state "${definition.id}".`,
        });
      definitions.set(definition.id, definition.type);
      if (!stateValueMatches(definition.type, definition.initial))
        diagnostics.push({
          path: `${path}/state/${i}/initial`,
          screenId: screen.id,
          message: `Expected ${definition.type}.`,
        });
    });
    const scenarios = new Set<string>();
    (screen.scenarios ?? []).forEach((scenario, i) => {
      if (scenarios.has(scenario.id))
        diagnostics.push({
          path: `${path}/scenarios/${i}/id`,
          screenId: screen.id,
          message: `Duplicate scenario "${scenario.id}".`,
        });
      scenarios.add(scenario.id);
      for (const [key, value] of Object.entries(scenario.overrides)) {
        const type = definitions.get(key);
        if (!type || !stateValueMatches(type, value))
          diagnostics.push({
            path: at(`${path}/scenarios/${i}/overrides`, key),
            screenId: screen.id,
            message: type ? `Expected ${type}.` : `Unknown state "${key}".`,
          });
      }
    });
    return definitions;
  });

  let actionCount = 0;
  for (const { node, path } of mockupNodes(document)) {
    const index = Number(path.split("/")[2]);
    const definitions = states[index];
    const screenId = document.screens[index].id;
    const behavior = behaviorFor(node.component);
    const issue = (location: string, message: string) =>
      diagnostics.push({
        path: location,
        message,
        screenId,
        nodeId: node.id,
        component: node.component,
      });
    for (const [key, binding] of Object.entries(node.bindings ?? {})) {
      const location = at(at(path, "bindings"), key);
      const accepted =
        behavior && Object.hasOwn(behavior.bindings, key)
          ? behavior.bindings[key]
          : undefined;
      const type = definitions.get(binding.state);
      if (!accepted)
        issue(
          location,
          "Property does not support a state binding for this component.",
        );
      else if (!type || !accepted.includes(type))
        issue(
          at(location, "state"),
          type
            ? `Expected ${accepted.join(" or ")} state, got ${type}.`
            : `Unknown state "${binding.state}".`,
        );
      if (
        Object.hasOwn(node.props ?? {}, key) ||
        Object.hasOwn(node.elements ?? {}, key)
      ) {
        issue(location, "This property also appears in props or elements.");
      }
      const fallback = controlledDefaults[key];
      if (fallback && Object.hasOwn(node.props ?? {}, fallback))
        issue(location, `Remove "${fallback}" when binding "${key}".`);
    }
    if (node.visibleWhen) {
      const type = definitions.get(node.visibleWhen.state);
      if (!type)
        issue(
          at(at(path, "visibleWhen"), "state"),
          `Unknown state "${node.visibleWhen.state}".`,
        );
      else if (
        type.endsWith("[]") ||
        (node.visibleWhen.equals === undefined
          ? type !== "boolean"
          : !stateValueMatches(type, node.visibleWhen.equals))
      ) {
        issue(
          at(path, "visibleWhen"),
          "Visibility requires boolean state or an equality literal matching scalar state.",
        );
      }
    }
    if (containsFileType(node.props)) {
      issue(
        at(path, "props"),
        "File inputs are outside the interactive prototype subset.",
      );
    }
    if (
      node.component === "Tabs" &&
      (node.events?.onChange || node.bindings?.value)
    ) {
      const values = (node.children ?? []).map((child) =>
        typeof child === "string" ? undefined : child.props?.value,
      );
      if (
        values.some((value) => typeof value !== "string") ||
        new Set(values).size !== values.length
      )
        issue(
          at(path, "children"),
          "Controlled Tabs require unique literal string values on their children.",
        );
    }
    if (
      node.component === "Select" &&
      (node.events?.onChange || node.bindings?.value) &&
      (node.props?.multiple ||
        (node.children ?? []).some(
          (child) =>
            typeof child === "string" || typeof child.props?.value !== "string",
        ))
    ) {
      issue(
        path,
        "Controlled Select requires single selection and literal string MenuItem values.",
      );
    }
    for (const [key, actions] of Object.entries(node.events ?? {})) {
      actionCount += actions.length;
      if (actionCount > 500)
        throw new SpecError(
          "SPEC_INTERACTION",
          "Interactive action limit exceeded.",
          [
            {
              path,
              screenId,
              nodeId: node.id,
              message: "At most 500 event actions are supported per document.",
            },
          ],
        );
      const location = at(at(path, "events"), key);
      const event = behavior?.events[key as EventName];
      if (!event) {
        issue(location, "Event is not approved for this component.");
        continue;
      }
      if (
        key === "onClick" &&
        (node.props?.href !== undefined ||
          node.props?.component === "a" ||
          node.props?.type === "submit")
      ) {
        issue(
          location,
          "Action buttons cannot also navigate through a link or submit a form.",
        );
      }
      actions.forEach((action, i) => {
        const atAction = at(location, i);
        if (action.action === "navigate") {
          if (!indexes.has(action.screen))
            issue(at(atAction, "screen"), `Unknown screen "${action.screen}".`);
          if (i !== actions.length - 1)
            issue(
              atAction,
              "Navigation must be the final action and can appear only once.",
            );
          return;
        }
        if (action.action === "resetState") {
          for (const [i, target] of action.targets.entries()) {
            if (!definitions.has(target))
              issue(
                at(at(atAction, "targets"), i),
                `Unknown state "${target}".`,
              );
          }
          return;
        }
        const type = definitions.get(action.target);
        if (!type)
          issue(at(atAction, "target"), `Unknown state "${action.target}".`);
        else if (action.action === "toggleState" && type !== "boolean")
          issue(at(atAction, "target"), "Toggle requires boolean state.");
        else if (
          action.action === "setState" &&
          !stateValueMatches(type, action.value)
        )
          issue(at(atAction, "value"), `Expected ${type}.`);
        else if (action.action === "setFromEvent") {
          const value = event.value;
          if (!value || value.id !== action.value)
            issue(
              at(atAction, "value"),
              "This event does not expose that value.",
            );
          else {
            const bound = node.bindings?.[value.binding];
            const expected =
              value.adapter === "slider" &&
              bound &&
              definitions.get(bound.state) === "number[]"
                ? "number[]"
                : value.type;
            if (type !== expected && type !== `nullable-${expected}`)
              issue(
                at(atAction, "target"),
                `Event value requires ${expected} state.`,
              );
            else if (!bound)
              issue(
                at(atAction, "value"),
                `Bind the controlled "${value.binding}" property before using this event value.`,
              );
          }
        }
      });
    }
    if (
      node.component === "TablePagination" &&
      node.events?.onPageChange &&
      !node.bindings?.page
    )
      issue(
        at(path, "bindings"),
        "TablePagination requires a controlled page binding.",
      );
  }

  if (diagnostics.length)
    throw new SpecError(
      "SPEC_INTERACTION",
      "Interactive mockup has invalid behavior.",
      diagnostics.slice(0, 40),
    );
}
