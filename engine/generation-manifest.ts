import { createHash } from "node:crypto";
import { Ajv } from "ajv";
import { version as formatterVersion } from "prettier";
import schema from "../schemas/generation.v1.json" with { type: "json" };
import type { Dependencies } from "./resolution.ts";
import { isStable } from "./resolution.ts";
import {
  screenExportName,
  screenFile,
  type SourceRange,
} from "./screen-source.ts";
import { CommandError } from "./npm.ts";

export const generatorVersion = "react-screen-v1";
export { formatterVersion };

export interface InputHashes {
  specification: string;
  theme: string;
  themeSource: string;
  lockfile: string;
  packageManifest: string;
}

export interface GeneratedScreen {
  id: string;
  exportName: string;
  file: string;
  viewport: { width: number; height: number };
  ranges: SourceRange[];
}

export interface GenerationManifest {
  schemaVersion: 1;
  generatorVersion: string;
  formatterVersion: string;
  inputs: InputHashes;
  dependencies: Dependencies;
  screens: GeneratedScreen[];
  files: Record<string, string>;
  integrity: string;
}

const validate = new Ajv({ ownProperties: true }).compile<GenerationManifest>(
  schema,
);

export function hash(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function manifestJson(manifest: GenerationManifest): string {
  return JSON.stringify(manifest, null, 2) + "\n";
}

export function createManifest(
  inputs: InputHashes,
  dependencies: Dependencies,
  screens: GeneratedScreen[],
  sources: ReadonlyMap<string, string>,
): GenerationManifest {
  const body = {
    schemaVersion: 1 as const,
    generatorVersion,
    formatterVersion,
    inputs,
    dependencies,
    screens,
    files: Object.fromEntries(
      [...sources].map(([file, source]) => [file, hash(source)]),
    ),
  };
  return { ...body, integrity: hash(JSON.stringify(body)) };
}

export function parseManifest(text: string): GenerationManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CommandError(
      "GENERATION_MANIFEST",
      "Generated manifest is not valid JSON.",
    );
  }
  if (
    value !== null &&
    typeof value === "object" &&
    "schemaVersion" in value &&
    value.schemaVersion !== 1
  ) {
    throw new CommandError(
      "GENERATION_MANIFEST_VERSION",
      "Unsupported generation manifest schema version.",
    );
  }
  if (!validate(value))
    throw new CommandError(
      "GENERATION_MANIFEST",
      "Generated manifest does not satisfy schema v1.",
    );

  const { integrity, ...body } = value;
  const ids = new Set(value.screens.map(({ id }) => id));
  const expected = new Set([
    "index.ts",
    ...value.screens.map(({ id }) => screenFile(id)),
  ]);
  if (
    integrity !== hash(JSON.stringify(body)) ||
    ids.size !== value.screens.length ||
    value.screens.some(
      ({ id, file, exportName, ranges }) =>
        file !== screenFile(id) ||
        exportName !== screenExportName(id) ||
        ranges.some(({ start, end }) => start >= end),
    ) ||
    !Object.values(value.dependencies).every(isStable) ||
    Object.keys(value.files).length !== expected.size ||
    Object.keys(value.files).some((file) => !expected.has(file))
  ) {
    throw new CommandError(
      "GENERATION_MANIFEST",
      "Generated manifest integrity or file ownership metadata is invalid.",
    );
  }
  return value;
}
