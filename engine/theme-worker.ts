import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, relative } from "node:path";
import { describeFailure, isSystemFailure } from "./system-errors.ts";

const [workspace, mui] = process.argv.slice(2);
let operation = "read theme JSON from stdin";
let target = workspace;
let constructing = false;
try {
  process.stdin.setEncoding("utf8");
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const config = JSON.parse(input);
  const require = createRequire(join(workspace, "package.json"));
  operation = "resolve @mui/material/styles";
  target = mui;
  const resolved = require.resolve("@mui/material/styles");
  operation = "realpath MUI styles entry";
  target = resolved;
  const entry = realpathSync(resolved);
  const local = relative(mui, entry);
  if (!local || local === ".." || /^\.\.[/\\]/.test(local) || isAbsolute(local))
    throw new Error("MUI styles resolved outside the pinned workspace package");

  operation = "load native MUI styles";
  target = entry;
  const { createTheme } = require(entry);
  if (typeof createTheme !== "function")
    throw new Error("Missing MUI createTheme export");

  operation = "execute native MUI createTheme";
  constructing = true;
  createTheme(config);
} catch (error) {
  console.error(describeFailure(error, operation, target));
  process.exitCode = constructing && !isSystemFailure(error) ? 3 : 2;
}
