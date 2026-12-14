import { Ajv } from "ajv";
import { hash } from "./generation-manifest.ts";
import { CommandError } from "./npm.ts";

export interface RenderRecord {
  id: string;
  scenarioId?: string;
  initialStateHash?: string;
  generation: string;
  source: string;
  theme: string;
  lockfile: string;
  fingerprint: string;
  viewport: { width: number; height: number };
  mode: "viewport" | "full-page";
  instrumented: boolean;
  environment: {
    renderer: string;
    browser: "chromium";
    browserVersion: string;
    playwright: string;
    platform: string;
    osRelease: string;
    architecture: string;
    locale: string;
    timezoneId: string;
    colorScheme: string;
    reducedMotion: string;
    deviceScaleFactor: number;
    serviceWorkers: string;
  };
  screenshot: { file: string; hash: string; width: number; height: number };
  metadata: { file: string; hash: string };
  diagnostics: { warnings: number; codes: string[] };
}

export interface RenderManifest {
  schemaVersion: 1;
  screens: RenderRecord[];
  integrity: string;
}

const digest = { type: "string", pattern: "^[a-f0-9]{64}(?![\\s\\S])" };
const text = { type: "string", minLength: 1 };
const dimension = { type: "integer", minimum: 1 };
const object = (
  properties: Record<string, object>,
  optional: string[] = [],
) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
  properties,
});
const validate = new Ajv({ ownProperties: true }).compile<RenderManifest>(
  object({
    schemaVersion: { const: 1 },
    screens: {
      type: "array",
      minItems: 1,
      maxItems: 1000,
      items: object(
        {
          id: { type: "string", pattern: "^[a-z][a-z0-9-]{0,63}(?![\\s\\S])" },
          scenarioId: {
            type: "string",
            pattern: "^[a-z][a-z0-9-]{0,63}(?![\\s\\S])",
          },
          initialStateHash: digest,
          generation: digest,
          source: digest,
          theme: digest,
          lockfile: digest,
          fingerprint: digest,
          viewport: object({ width: dimension, height: dimension }),
          mode: { enum: ["viewport", "full-page"] },
          instrumented: { type: "boolean" },
          environment: object({
            renderer: text,
            browser: { const: "chromium" },
            browserVersion: text,
            playwright: text,
            platform: text,
            osRelease: text,
            architecture: text,
            locale: text,
            timezoneId: text,
            colorScheme: text,
            reducedMotion: text,
            deviceScaleFactor: dimension,
            serviceWorkers: text,
          }),
          screenshot: object({
            file: text,
            hash: digest,
            width: dimension,
            height: dimension,
          }),
          metadata: object({ file: text, hash: digest }),
          diagnostics: object({
            warnings: { type: "integer", minimum: 0 },
            codes: { type: "array", items: text },
          }),
        },
        ["scenarioId", "initialStateHash"],
      ),
    },
    integrity: digest,
  }),
);

export function renderKey(id: string, scenario?: string) {
  return scenario === undefined ? id : `${id}.scenario-${scenario}`;
}

export function renderPaths(id: string, scenario?: string) {
  const key = renderKey(id, scenario);
  return {
    screenshot: `screens/screen-${key}.png`,
    metadata: `screens/screen-${key}.metadata.json`,
  };
}

export function renderManifest(screens: RenderRecord[]): RenderManifest {
  const body = {
    schemaVersion: 1 as const,
    screens: [...screens].sort((a, b) =>
      renderKey(a.id, a.scenarioId) < renderKey(b.id, b.scenarioId)
        ? -1
        : Number(renderKey(a.id, a.scenarioId) > renderKey(b.id, b.scenarioId)),
    ),
  };
  return { ...body, integrity: hash(JSON.stringify(body)) };
}

export function parseRenderManifest(bytes: Buffer): RenderManifest {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new CommandError(
      "RENDER_MANIFEST",
      "Rendering manifest is malformed.",
    );
  }
  if (
    value &&
    typeof value === "object" &&
    "schemaVersion" in value &&
    value.schemaVersion !== 1
  ) {
    throw new CommandError(
      "RENDER_MANIFEST_VERSION",
      "Unsupported rendering manifest version.",
    );
  }
  if (
    !validate(value) ||
    new Set(
      value.screens.map(({ id, scenarioId }) => renderKey(id, scenarioId)),
    ).size !== value.screens.length ||
    value.screens.some(
      ({ id, scenarioId, initialStateHash, screenshot, metadata }) =>
        (scenarioId !== undefined && initialStateHash === undefined) ||
        screenshot.file !== renderPaths(id, scenarioId).screenshot ||
        metadata.file !== renderPaths(id, scenarioId).metadata,
    ) ||
    !bytes.equals(Buffer.from(renderJson(renderManifest(value.screens))))
  ) {
    throw new CommandError(
      "RENDER_MANIFEST",
      "Rendering manifest integrity or artifact ownership is invalid.",
    );
  }
  return value;
}

export function renderJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

export function pngDimensions(png: Buffer) {
  if (
    png.length < 33 ||
    png.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
    png.readUInt32BE(8) !== 13 ||
    png.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw new CommandError("RENDER_PNG", "Chromium returned an invalid PNG.");
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}
