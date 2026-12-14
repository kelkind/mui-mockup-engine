import type {
  EventName,
  EventValue,
  StateType,
} from "../engine/interaction-types.ts";

export interface EventCapability {
  callback: EventName;
  value?: {
    id: EventValue;
    type: "string" | "boolean" | "number";
    binding: string;
    adapter:
      | "input"
      | "checked"
      | "argument"
      | "select"
      | "tab"
      | "slider"
      | "rows";
  };
}
export interface Behavior {
  bindings: Record<string, readonly StateType[]>;
  events: Partial<Record<EventName, EventCapability>>;
  limitations?: string;
}

const disabled = { disabled: ["boolean"] } as const;
const open = { open: ["boolean"] } as const;
const checked = { ...disabled, checked: ["boolean"] } as const;
const text = { value: ["string"] } as const;
const number = { value: ["number"] } as const;
const click = { onClick: { callback: "onClick" } } as const;
const close = { onClose: { callback: "onClose" } } as const;
const change = (
  id: EventValue,
  type: NonNullable<EventCapability["value"]>["type"],
  binding: string,
  adapter: NonNullable<EventCapability["value"]>["adapter"],
): Behavior["events"] => ({
  onChange: { callback: "onChange", value: { id, type, binding, adapter } },
});

const behaviors: Record<string, Behavior> = {
  Button: { bindings: { ...disabled, loading: ["boolean"] }, events: click },
  IconButton: {
    bindings: { ...disabled, loading: ["boolean"] },
    events: click,
  },
  TextField: {
    bindings: {
      ...text,
      ...disabled,
      label: ["string"],
      helperText: ["string"],
      error: ["boolean"],
    },
    events: change("value", "string", "value", "input"),
  },
  Checkbox: {
    bindings: checked,
    events: change("checked", "boolean", "checked", "checked"),
  },
  Switch: {
    bindings: checked,
    events: change("checked", "boolean", "checked", "checked"),
  },
  RadioGroup: {
    bindings: text,
    events: change("value", "string", "value", "argument"),
  },
  Select: {
    bindings: { ...text, ...disabled },
    events: change("value", "string", "value", "select"),
    limitations: "Single string selection with non-native MenuItem options.",
  },
  Slider: {
    bindings: { ...disabled, value: ["number", "number[]"] },
    events: change("value", "number", "value", "slider"),
    limitations:
      "A single value or numeric range. Callback marks are deferred.",
  },
  Tabs: {
    bindings: text,
    events: change("value", "string", "value", "tab"),
    limitations: "Use literal string values on each Tab.",
  },
  Tab: { bindings: { ...disabled, label: ["string"] }, events: click },
  Accordion: {
    bindings: { ...disabled, expanded: ["boolean"] },
    events: change("expanded", "boolean", "expanded", "argument"),
  },
  Dialog: { bindings: open, events: close },
  Drawer: { bindings: open, events: close },
  Snackbar: {
    bindings: { ...open, message: ["string", "nullable-string"] },
    events: close,
    limitations: "Dismissal is explicit. Timers are deferred.",
  },
  TablePagination: {
    bindings: { page: ["number"], rowsPerPage: ["number"], count: ["number"] },
    events: {
      onPageChange: {
        callback: "onPageChange",
        value: {
          id: "page",
          type: "number",
          binding: "page",
          adapter: "argument",
        },
      },
      onRowsPerPageChange: {
        callback: "onRowsPerPageChange",
        value: {
          id: "rowsPerPage",
          type: "number",
          binding: "rowsPerPage",
          adapter: "rows",
        },
      },
    },
    limitations:
      "Controls update pagination state. Automatic data slicing is deferred.",
  },
  Alert: { bindings: {}, events: close },
  LinearProgress: { bindings: number, events: {} },
  CircularProgress: { bindings: number, events: {} },
};

export function behaviorFor(component: string): Behavior | undefined {
  return Object.hasOwn(behaviors, component) ? behaviors[component] : undefined;
}
