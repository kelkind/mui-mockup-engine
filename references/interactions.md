# Declarative interactions

The [v2 mockup schema](../schemas/mockup.v2.json) adds screen-local state, bindings, approved events, conditional visibility, and named scenarios. The [invitation prototype](../tests/fixtures/prototypes/invitations.json) demonstrates an editable dialog, a switch, tabs, a notification, and navigation. The [control signatures fixture](../tests/fixtures/prototypes/controls.json) exercises additional native callback types.

Static v1 documents, patches, and archived snapshots remain supported. A v1 document gains interactive fields through an explicit revision containing `enableInteractions` before its behavior edits, or by creating a new v2 workspace specification. Engine commands do not migrate a document implicitly. Restoration can return to either version while preserving historical bytes.

## State and bindings

Each screen can declare 40 state variables. IDs follow the existing stable ID convention. Supported types are `boolean`, `string`, finite `number`, the `nullable-` form of each scalar, and homogeneous `boolean[]`, `string[]`, and `number[]` arrays of up to 50 items. A variable must declare an initial value of that type. State is local to the mounted screen. Another screen cannot read or write it.

A binding attaches one declared state value to an approved native property. A property can appear in exactly one of `props`, `elements`, or `bindings`. A controlled value cannot also declare its corresponding native default prop. TypeScript checks the bound value against the installed MUI declaration, including renamed or unavailable version-specific props. Read-only bindings can display state updated by another control.

```json
{
  "id": "email-field",
  "component": "TextField",
  "props": { "label": "Email" },
  "bindings": { "value": { "state": "email" } },
  "events": {
    "onChange": [
      { "action": "setFromEvent", "target": "email", "value": "value" }
    ]
  }
}
```

Set `visibleWhen` to a boolean state reference such as `{ "state": "show-review" }`, or compare a scalar to a typed literal with `{ "state": "tab", "equals": "review" }`. The native prop still has to accept the resulting JSX type. A required non-null element property can reject a conditional element.

## Approved events

Each event supports up to 12 actions, with at most 500 per document. Actions execute in order. `setState` assigns a literal, `setFromEvent` reads an approved native callback value, `toggleState` flips a boolean, and `resetState` sets one or more variables to their mount-time values, including scenario overrides. Notification visibility and content use ordinary state bound to Snackbar. One `navigate` action may appear at the end of an event. It targets a declared screen ID.

| Components                      | Events and approved values                                                                                                                                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button, IconButton, Tab         | `onClick` with no derived value. Action controls cannot also follow an href or submit a form.                                                                                                                        |
| TextField                       | `onChange` uses the input target's string `value`.                                                                                                                                                                   |
| Checkbox, Switch                | `onChange` uses the input target's boolean `checked`.                                                                                                                                                                |
| RadioGroup, Select              | `onChange` reads a string `value` through the component's native callback. Select supports non-native, single-string MenuItem options.                                                                               |
| Tabs                            | `onChange` accepts a string `value` from the second callback argument. Controlled tabs need unique literal string values.                                                                                            |
| Slider                          | `onChange` accepts a finite scalar or numeric range `value` through the second argument, according to its binding.                                                                                                   |
| Accordion                       | `onChange` reads the second argument as boolean `expanded`.                                                                                                                                                          |
| Drawer, Dialog, Snackbar, Alert | `onClose` has no derived value. Configure an explicit dismissal action. Snackbar timers remain deferred.                                                                                                             |
| TablePagination                 | `onPageChange` uses the numeric `page` argument. `onRowsPerPageChange` can read numeric `rowsPerPage` from the native input. V2 requires a page binding and the page callback. Actual data slicing remains deferred. |

Use `component inspect <workspace> <id>` for the approved binding list, native callback name, and adapter. A derived value requires a binding on its corresponding controlled prop and a compatible target type. It can update that state or another compatible variable. Other native string, boolean, and number props can remain literal. A set operation may introduce values the native component considers out of range, so authors still need valid options, counts, and numeric bounds.

Plain event handler props remain invalid. JSON cannot supply handlers, executable expressions, timers, network or storage operations, DOM access, or file inputs. Static local collections, repeated instance IDs, and filtering are deferred until their identity and revision semantics can be designed together.

## Generated React, navigation, and scenarios

Interactive screens export native React functions with typed state and optional `initialState` and `onNavigate` inputs where needed. The emitter uses one functional state update for the event's ordered mutations and captures native event values before the update. It preserves mapping ranges for bindings, events, action statements, initial values, and visibility expressions. Scenario overrides are passed by the preview shell rather than embedded in the ordinary generated screen modules. V1 screens retain their static output.

For example, a generated text field callback has this shape:

```tsx
<TextField
  value={screenState.email}
  onChange={(event) => {
    const eventValue = event.target.value;
    setScreenState((previousState) => {
      const nextState = { ...previousState };
      nextState.email = eventValue;
      return nextState;
    });
  }}
/>
```

The foreground preview uses the verified generated screen entry points and one React navigation shell. Navigation remounts the destination and resets it to its default state, even when navigating to the current screen. The initial preview query can select a screen and scenario. Navigation does not change the URL, synchronize browser history, or persist browser state to the workspace. The [standalone export shell](export.md) uses the same native screen dispatch and default-state remount behavior. Component consumers can connect their own typed navigation callbacks.

Each screen may declare up to 20 named scenarios with ID, display name, and typed `overrides`. Omitted variables keep their default state. A scenario opens a fresh context with the overrides supplied at mount. Ordinary rendering captures each screen's default state. To capture named scenarios, request each one explicitly.

```sh
npm run --silent cli -- preview demo --screen invitations --scenario open-dialog
npm run --silent cli -- render demo --screen invitations --scenario open-dialog
npm run --silent cli -- render inspect demo
```

Default captures retain `screens/screen-invitations.png`. A named scenario uses `screens/screen-invitations.scenario-open-dialog.png` and the matching metadata filename. The rendering manifest keeps existing v1 records readable and adds scenario ID and effective initial-state hash for interactive captures. Freshness also includes generated source, theme, pins, viewport, and browser environment. Editing only one scenario's overrides can leave the default and other scenarios current after regeneration. Changing the screen's generated code can stale all of its scenarios. Capturing one scenario preserves other tracked captures. Existing asset and external network restrictions apply.

## Revisions and verification

Interactive patches add `enableInteractions`, `setStateDefinition`, `removeStateDefinition`, `setBinding`, `unsetBinding`, `setEvent`, `unsetEvent`, `setScenario`, `removeScenario`, and `setVisibility`. Set operations add or replace the explicitly addressed definition. Set visibility to null to remove it. Navigation edits use the event operation. The engine validates the entire candidate, so removing a state or a screen still referenced elsewhere fails without committing. Previews and diffs report changed state and scenario IDs and node behavior fields. The original revision and patch snapshots remain restorable.

Run `npm test` offline and `npm run test:interactions:integration` for installed MUI and Chromium. The live suite passed with MUI 5.18.0, 7.3.11, and 9.6.0. It checked the native callback matrix, compiled generated TSX independently, used browser assertions for the invitation flow, and verified repeatable scenario captures and interactive restoration. It used macOS arm64, Node.js 26.5.0, npm 11.17.0, and Chromium 151.0.7922.34. Registry and browser access required sandbox approval. Temporary workspaces were removed.

## Agent workflow

Describe the flow as a small set of screen-local state variables, initial values, native controls, state transitions, and destination screens. Inspect each relevant control for actual supported bindings and callbacks. Use the contracts above for bindings, state actions, visibility, and navigation. Use scenario overrides for a reproducible named start state. Capture scenarios explicitly. Use ordinary defaults for the normal workflow.

For an accepted v1 design, include `enableInteractions` at the start of the targeted patch when the user needs supported interactions. For v2, change only relevant definitions, events, and nodes. Review references when removing state, controls, or destination screens. Check mount, cancellation/reset, navigation, and relevant scenarios. Explain local simulation boundaries and suggest a static or supported simulated alternative for unsupported behavior.
