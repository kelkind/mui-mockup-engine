// JSON.stringify converts -0 to 0. Keep native numeric options intact while
// preserving object enumeration and array order in the accepted snapshot.
export function orderedJson(value: unknown, pretty = false, depth = 0): string {
  if (Object.is(value, -0)) return "-0";
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "null";
  const array = Array.isArray(value);
  const entries = Object.entries(value)
    .filter(([, item]) => array || item !== undefined)
    .map(
      ([key, item]) =>
        (array ? "" : JSON.stringify(key) + (pretty ? ": " : ":")) +
        orderedJson(item, pretty, depth + 1),
    );
  const [open, close] = array ? ["[", "]"] : ["{", "}"];
  if (!entries.length || !pretty) return open + entries.join(",") + close;
  const indent = "  ".repeat(depth + 1);
  return (
    open +
    "\n" +
    indent +
    entries.join(",\n" + indent) +
    "\n" +
    "  ".repeat(depth) +
    close
  );
}
