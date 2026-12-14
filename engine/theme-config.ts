import { Ajv } from "ajv";
import schema from "../schemas/theme.v1.json" with { type: "json" };
import { CommandError } from "./npm.ts";

import {
  schemaDiagnostic,
  unsafeJson,
  type JsonObject,
} from "./json-validation.ts";

export type ThemeConfig = JsonObject;

const validate = new Ajv({
  allErrors: true,
  allowUnionTypes: true,
  ownProperties: true,
}).compile<ThemeConfig>(schema);
export function parseTheme(text: string): ThemeConfig {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new CommandError(
      "THEME_STRUCTURE",
      "Invalid theme JSON at /.",
      String(error),
    );
  }

  const unsafe = unsafeJson(value, 64);
  if (unsafe)
    throw new CommandError(
      "THEME_STRUCTURE",
      `${unsafe.path}: ${unsafe.message}`,
    );

  if (!validate(value)) {
    const detail = validate.errors
      ?.map(schemaDiagnostic)
      .map(({ path, message }) => `${path}: ${message}`)
      .join("\n");
    throw new CommandError(
      "THEME_STRUCTURE",
      "Theme configuration does not satisfy schema v1.",
      detail,
    );
  }
  return value;
}

export function themeJson(config: ThemeConfig): string {
  return JSON.stringify(config, null, 2) + "\n";
}

export function themeSource(config: ThemeConfig): string {
  return [
    'import { createTheme, type ThemeOptions } from "@mui/material/styles";',
    "",
    `export const themeOptions = ${themeJson(config).trimEnd()} satisfies ThemeOptions;`,
    "",
    "export const theme = createTheme(themeOptions);",
    "",
  ].join("\n");
}
