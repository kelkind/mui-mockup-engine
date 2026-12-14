import { join } from "node:path";
import { viteVersion } from "./render-config.ts";
import { CommandError } from "./npm.ts";
import { packages, type Dependencies } from "./resolution.ts";
import { readRegular, jsonObject } from "./workspace-files.ts";

export async function readLock(
  path: string,
  dependencies: Dependencies,
): Promise<Buffer> {
  const bytes = await readRegular(path);
  const lock = jsonObject(bytes, "package-lock.json");
  const entries = lock.packages as
    | Record<string, { version?: unknown; resolved?: unknown; link?: unknown }>
    | undefined;
  if (
    !entries ||
    !packages.every(
      (pkg) => entries[`node_modules/${pkg}`]?.version === dependencies[pkg],
    )
  ) {
    throw new CommandError(
      "INVALID_WORKSPACE",
      "The lockfile does not contain the exact workspace pins.",
    );
  }
  for (const [key, entry] of Object.entries(entries)) {
    if (
      !entry ||
      (key &&
        !/^(?:node_modules\/(?:@[a-z0-9_.-]+\/)?[a-z0-9_][a-z0-9_.-]*\/?)+$/i.test(
          key,
        )) ||
      entry.link ||
      (entry.resolved !== undefined &&
        (typeof entry.resolved !== "string" ||
          !/^https?:\/\//i.test(entry.resolved)))
    ) {
      throw new CommandError(
        "INVALID_WORKSPACE",
        "The lockfile must contain registry packages without local paths or links.",
      );
    }
  }
  return bytes;
}

export async function readWorkspacePins(
  path: string,
  dependencies: Dependencies,
) {
  const manifestBytes = await readRegular(join(path, "package.json"));
  const manifest = jsonObject(manifestBytes, "package.json");
  const lock = await readLock(join(path, "package-lock.json"), dependencies);
  const vite = Object.hasOwn(manifest.devDependencies ?? {}, "vite")
    ? viteVersion
    : undefined;
  const runtime = manifest.dependencies as Record<string, unknown> | undefined;
  const dev = manifest.devDependencies as Record<string, unknown> | undefined;
  if (
    !runtime ||
    !dev ||
    Object.keys(runtime).length !== 6 ||
    Object.keys(dev).length !== (vite ? 3 : 2) ||
    (vite !== undefined && dev.vite !== vite) ||
    !packages.every(
      (pkg) =>
        (pkg.startsWith("@types/") ? dev : runtime)[pkg] === dependencies[pkg],
    )
  ) {
    throw new CommandError(
      "INVALID_WORKSPACE",
      "The manifest dependency pins differ from workspace metadata.",
    );
  }
  const lockPackages = jsonObject(lock, "package-lock.json").packages as Record<
    string,
    { version?: unknown; devDependencies?: Record<string, unknown> }
  >;
  if (
    lockPackages[""]?.devDependencies?.vite !== vite ||
    (vite && lockPackages["node_modules/vite"]?.version !== vite)
  ) {
    throw new CommandError(
      "INVALID_WORKSPACE",
      "Preview tooling pins differ between the package manifest and lockfile.",
    );
  }
  return { manifest: manifestBytes, lock, vite };
}

export function lockResolutionChanges(beforeLock: Buffer, afterLock: Buffer) {
  const before = jsonObject(beforeLock, "package-lock.json").packages as Record<
    string,
    unknown
  >;
  const after = jsonObject(afterLock, "package-lock.json").packages as Record<
    string,
    unknown
  >;
  const resolution = (entry: unknown) => {
    if (!entry || typeof entry !== "object") return undefined;
    return ["version", "resolved", "integrity"].map((key) =>
      Reflect.get(entry, key),
    );
  };
  return Object.keys(before)
    .filter(
      (key) =>
        key &&
        JSON.stringify(resolution(before[key])) !==
          JSON.stringify(resolution(after[key])),
    )
    .sort();
}
