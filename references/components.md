# Select native components

Start with the semantic role. Use `component list <workspace>` when the registry name is uncertain. Inspect individual installed components with `component inspect <workspace> <component-id>` for native props, permitted child/element composition, and v2 behavior. The [registry guide](mockups.md#component-registry) is a compact index. Installed typing and candidate validation decide compatibility.

| Pattern                    | Native composition to consider                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Header and side navigation | AppBar with Toolbar for a header. List, ListItemButton and ListItemText for persistent navigation. Use Drawer only within its supported open/close contract. |
| Toolbar, search, filters   | Stack with a labeled TextField or supported Select and a clear Button action. Editable inputs can be simulated without promising data filtering.             |
| Table                      | TableContainer, Table, TableHead and TableBody, TableRow, then TableCell. Use text or Chip for status. Pagination state does not slice the rows.             |
| Form and settings          | Stack with labeled TextField; use FormControlLabel with `elements.control` for a Checkbox or Switch. Group related controls under headings.                  |
| Detail and dashboard       | Container and Stack or version-checked Grid; use Typography for headings, Paper or Card selectively, and native tables for repeated records.                 |
| Dialog                     | DialogTitle, DialogContent and DialogActions in Dialog. Link its accessible title, then use the supported open binding and dismissal event for v2.           |
| Notification               | Alert for feedback in place, Snackbar for state-driven feedback with explicit dismissal. Timed dismissal is deferred.                                        |
| Empty or loading           | Typography with a relevant action, or Skeleton and native progress indicators. Capture the requested state explicitly.                                       |
| Tabs                       | Tabs with Tab children and unique string values in v2, plus conditional visibility for the corresponding panel.                                              |
| Responsive layout          | Use responsive `sx` values or supported Stack props. Inspect Grid props for the installed major.                                                             |

MUI X and DataGrid are outside the registry. Dynamic collections, filtering, custom executable components, and asset bundling are deferred. A native Table can show representative records without implying a live DataGrid or real search.
