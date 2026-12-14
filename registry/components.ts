export interface ComponentEntry {
  id: string;
  package: "@mui/material" | "@mui/icons-material";
  module: string;
  exportName: string;
  category: string;
  purpose: string;
  children: "content" | "elements" | "single-element" | "none";
  elementProps: readonly string[];
  allowedChildren?: readonly string[];
  allowedParents?: readonly string[];
  requiredElementProp?: string;
  support: "static" | "partial" | "deferred";
  limitation?: string;
  guidance?: string;
}

type Rules = Partial<
  Pick<
    ComponentEntry,
    | "children"
    | "elementProps"
    | "allowedChildren"
    | "allowedParents"
    | "requiredElementProp"
    | "support"
    | "limitation"
    | "guidance"
  >
>;

function group(
  category: string,
  rows: [string, string, Rules?][],
): ComponentEntry[] {
  return rows.map(([id, purpose, rules]) => ({
    id,
    package: "@mui/material",
    module: "@mui/material",
    exportName: id,
    category,
    purpose,
    children: "content",
    elementProps: [],
    support: "static",
    ...rules,
  }));
}

const leaf = { children: "none" } as const;

export const components: readonly ComponentEntry[] = [
  ...group("layout", [
    ["Box", "General layout and styling container."],
    ["Stack", "One-dimensional layout with spacing."],
    [
      "Grid",
      "Responsive column layout.",
      { limitation: "Use the installed version's native Grid props." },
    ],
    ["Container", "Centered content with a maximum width."],
    ["Paper", "Elevated or outlined surface."],
    ["Divider", "Visual separator."],
  ]),
  ...group("display", [
    [
      "Typography",
      "Text and headings.",
      { guidance: "Choose a semantic heading level for section titles." },
    ],
    ["Avatar", "Image, initials, or icon representing a person."],
    [
      "Chip",
      "Compact label or status indicator.",
      { ...leaf, elementProps: ["label", "icon", "avatar"] },
    ],
    [
      "Badge",
      "Status or count attached to content.",
      { elementProps: ["badgeContent"] },
    ],
    [
      "Tooltip",
      "Supplementary text attached to one element.",
      {
        children: "single-element",
        elementProps: ["title"],
        guidance:
          "Give the trigger an accessible name independently of its tooltip.",
      },
    ],
    ["Skeleton", "Placeholder for loading content."],
  ]),
  ...group("input", [
    [
      "Button",
      "Labeled action.",
      { elementProps: ["startIcon", "endIcon", "loadingIndicator"] },
    ],
    [
      "IconButton",
      "Compact icon action.",
      {
        children: "elements",
        elementProps: ["loadingIndicator"],
        guidance: "Set aria-label when the button has no visible label.",
      },
    ],
    [
      "TextField",
      "Labeled text input.",
      { ...leaf, elementProps: ["label", "helperText"] },
    ],
    [
      "Select",
      "Selection from MenuItem options.",
      {
        children: "elements",
        allowedChildren: ["MenuItem"],
        elementProps: ["label"],
        support: "partial",
        limitation:
          "Use non-native options. Native option elements and custom renderValue functions are deferred.",
      },
    ],
    ["MenuItem", "Option or menu entry."],
    [
      "Checkbox",
      "Boolean choice.",
      { ...leaf, elementProps: ["icon", "checkedIcon", "indeterminateIcon"] },
    ],
    [
      "Radio",
      "Single choice in a group.",
      { ...leaf, elementProps: ["icon", "checkedIcon"] },
    ],
    [
      "RadioGroup",
      "Group of related choices.",
      { guidance: "Associate the group with a visible label." },
    ],
    [
      "Switch",
      "On/off control.",
      { ...leaf, elementProps: ["icon", "checkedIcon"] },
    ],
    ["FormControl", "Groups a field and its label or help text."],
    [
      "FormControlLabel",
      "Pairs a control with a label.",
      {
        ...leaf,
        elementProps: ["control", "label"],
        requiredElementProp: "control",
      },
    ],
    ["InputLabel", "Label for a form input."],
    ["FormHelperText", "Supporting text for a field."],
    [
      "Slider",
      "Numeric range control.",
      {
        ...leaf,
        support: "partial",
        limitation:
          "Use literal values, labels, and marks. Formatter callbacks are deferred.",
      },
    ],
    [
      "ButtonGroup",
      "Groups related buttons.",
      { children: "elements", allowedChildren: ["Button"] },
    ],
  ]),
  ...group("navigation", [
    ["AppBar", "Top-level application bar."],
    ["Toolbar", "Horizontal bar for controls and titles."],
    [
      "Drawer",
      "Side-panel surface.",
      {
        support: "partial",
        limitation:
          "Use a literal open state or permanent variant. Navigation and close actions are deferred.",
      },
    ],
    [
      "Tabs",
      "Tab labels for a static selected state.",
      {
        children: "elements",
        allowedChildren: ["Tab"],
        support: "partial",
        limitation: "Set a literal selected value. Tab switching is deferred.",
      },
    ],
    ["Tab", "Tab label.", { ...leaf, elementProps: ["icon", "label"] }],
    [
      "Breadcrumbs",
      "Hierarchical navigation trail.",
      { elementProps: ["separator"] },
    ],
    ["Link", "Text link.", { guidance: "Use meaningful link text." }],
    [
      "List",
      "Vertical collection of entries.",
      { elementProps: ["subheader"] },
    ],
    ["ListItem", "Entry in a list.", { elementProps: ["secondaryAction"] }],
    ["ListItemButton", "Action surface in a list."],
    [
      "ListItemText",
      "Primary and secondary list text.",
      { elementProps: ["primary", "secondary"] },
    ],
    ["ListItemIcon", "Icon aligned with list content."],
  ]),
  ...group("surface", [
    ["Card", "Self-contained content surface."],
    [
      "CardHeader",
      "Card title, subheader, avatar, and action.",
      { ...leaf, elementProps: ["title", "subheader", "avatar", "action"] },
    ],
    ["CardContent", "Main content inside a card."],
    ["CardActions", "Action row inside a card."],
    [
      "Accordion",
      "Expandable section shown in a literal state.",
      {
        support: "partial",
        limitation:
          "Use expanded or defaultExpanded for the represented state.",
      },
    ],
    [
      "AccordionSummary",
      "Heading for an accordion.",
      { elementProps: ["expandIcon"] },
    ],
    ["AccordionDetails", "Accordion body."],
    [
      "Dialog",
      "Modal workflow shown in a literal open state.",
      {
        support: "partial",
        limitation: "Modal actions and dismissal are deferred.",
        guidance:
          "Provide a visible DialogTitle and associate it using aria-labelledby.",
      },
    ],
    ["DialogTitle", "Heading inside a dialog."],
    ["DialogContent", "Main body of a dialog."],
    ["DialogActions", "Dialog action row."],
    [
      "Alert",
      "Status, warning, or error message.",
      { elementProps: ["action", "icon"] },
    ],
    [
      "Snackbar",
      "Transient notice shown in a literal open state.",
      {
        elementProps: ["message", "action"],
        support: "partial",
        limitation: "Use a literal open state and omit auto-hide timing.",
      },
    ],
    ["CircularProgress", "Circular progress indicator.", leaf],
    ["LinearProgress", "Horizontal progress indicator.", leaf],
  ]),
  ...group("table", [
    [
      "Table",
      "Semantic data table.",
      {
        children: "elements",
        allowedChildren: ["TableHead", "TableBody", "TableFooter"],
      },
    ],
    [
      "TableContainer",
      "Overflow container for a table.",
      { children: "elements", allowedChildren: ["Table"] },
    ],
    [
      "TableHead",
      "Table heading rows.",
      {
        children: "elements",
        allowedChildren: ["TableRow"],
        allowedParents: ["Table"],
      },
    ],
    [
      "TableBody",
      "Table data rows.",
      {
        children: "elements",
        allowedChildren: ["TableRow"],
        allowedParents: ["Table"],
      },
    ],
    [
      "TableRow",
      "Row of table cells.",
      {
        children: "elements",
        allowedChildren: ["TableCell", "TablePagination"],
        allowedParents: ["TableHead", "TableBody", "TableFooter"],
      },
    ],
    [
      "TableCell",
      "Header or data cell.",
      {
        allowedParents: ["TableRow"],
        guidance: "Use header cells and scope for clear table relationships.",
      },
    ],
    [
      "TableFooter",
      "Table footer rows.",
      {
        children: "elements",
        allowedChildren: ["TableRow"],
        allowedParents: ["Table"],
      },
    ],
    [
      "TablePagination",
      "Interactive pagination controls.",
      {
        ...leaf,
        allowedParents: ["TableRow"],
        support: "deferred",
        limitation:
          "The native component requires an executable onPageChange callback.",
      },
    ],
  ]),
];

const byId = new Map(components.map((entry) => [entry.id, entry]));
export const iconPattern = /^icon:([A-Z][A-Za-z0-9]{0,99})(?![\s\S])/;

export function componentEntry(id: string): ComponentEntry | undefined {
  const match = iconPattern.exec(id);
  if (!match) return byId.get(id);
  return {
    id,
    package: "@mui/icons-material",
    module: `@mui/icons-material/${match[1]}`,
    exportName: "default",
    category: "icon",
    purpose: "Native Material icon.",
    children: "none",
    elementProps: [],
    support: "static",
    guidance: "Label the containing action when the icon carries its name.",
  };
}
