export type Scalar = boolean | string | number | null;
export type StateValue = Scalar | (boolean | string | number)[];
export type StateType =
  | "boolean"
  | "string"
  | "number"
  | "nullable-boolean"
  | "nullable-string"
  | "nullable-number"
  | "boolean[]"
  | "string[]"
  | "number[]";

export interface StateDefinition {
  id: string;
  type: StateType;
  initial: StateValue;
}
export interface Scenario {
  id: string;
  name: string;
  overrides: Record<string, StateValue>;
}
export interface Binding {
  state: string;
}
export interface VisibilityCondition {
  state: string;
  equals?: Scalar;
}
export type EventName =
  | "onClick"
  | "onChange"
  | "onClose"
  | "onPageChange"
  | "onRowsPerPageChange";
export type EventValue =
  | "value"
  | "checked"
  | "expanded"
  | "page"
  | "rowsPerPage";
export type Action =
  | { action: "setState"; target: string; value: StateValue }
  | { action: "setFromEvent"; target: string; value: EventValue }
  | { action: "toggleState"; target: string }
  | { action: "resetState"; targets: string[] }
  | { action: "navigate"; screen: string };
