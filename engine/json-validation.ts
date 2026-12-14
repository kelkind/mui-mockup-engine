import type { ErrorObject } from "ajv";

export type JsonValue =
  | null
  | string
  | number
  | boolean
  | JsonValue[]
  | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

const forbiddenKeys = new Set(["__proto__", "prototype", "constructor"]);

export function at(path: string, key: string | number): string {
  return path + "/" + String(key).replaceAll("~", "~0").replaceAll("/", "~1");
}

export function unsafeJson(value: unknown, maxDepth: number) {
  const pending = [{ value, path: "", depth: 0 }];
  while (pending.length) {
    const current = pending.pop()!;
    if (current.depth > maxDepth) {
      return {
        path: current.path,
        message: `Nesting exceeds ${maxDepth} JSON levels.`,
      };
    }
    if (typeof current.value === "number" && !Number.isFinite(current.value)) {
      return {
        path: current.path || "/",
        message: "Expected a finite number.",
      };
    }
    if (current.value !== null && typeof current.value === "object") {
      for (const [key, child] of Object.entries(current.value).reverse()) {
        const path = at(current.path, key);
        if (forbiddenKeys.has(key))
          return { path, message: "Unsafe object key." };
        pending.push({ value: child, path, depth: current.depth + 1 });
      }
    }
  }
}

export function schemaDiagnostic({
  instancePath,
  keyword,
  params,
  message,
}: ErrorObject) {
  const property =
    params.additionalProperty ?? params.missingProperty ?? params.propertyName;
  return {
    path:
      (typeof property === "string"
        ? at(instancePath, property)
        : instancePath) || "/",
    message: message ?? keyword,
  };
}
