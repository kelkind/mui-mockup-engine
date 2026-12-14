import { createRequire } from "node:module";
import { join } from "node:path";
import { canonicalContainment } from "./filesystem-paths.ts";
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
  operation = "verify MUI styles package containment";
  target = resolved;
  const location = await canonicalContainment(mui, resolved);
  if (!location.inside)
    throw new Error(
      `MUI styles resolved outside the pinned workspace package: ${JSON.stringify(
        {
          ...location,
          platform: process.platform,
          architecture: process.arch,
        },
      )}`,
    );

  operation = "load native MUI styles";
  target = location.canonicalEntry;
  const { createTheme } = require(location.canonicalEntry);
  if (typeof createTheme !== "function")
    throw new Error("Missing MUI createTheme export");

  operation = "execute native MUI createTheme";
  constructing = true;
  createTheme(config);
} catch (error) {
  console.error(describeFailure(error, operation, target));
  process.exitCode = constructing && !isSystemFailure(error) ? 3 : 2;
}
