import semver from "semver";
import { CommandError, npmJson, type RunNpm } from "./npm.ts";

export const core = "@mui/material";
export const packages = [
  core,
  "@mui/icons-material",
  "react",
  "react-dom",
  "@emotion/react",
  "@emotion/styled",
  "@types/react",
  "@types/react-dom",
] as const;

type PackageName = (typeof packages)[number];
export type Dependencies = Record<PackageName, string>;

export interface PackageVersion {
  version: string;
  peerDependencies?: Record<string, string>;
  engines?: Record<string, string>;
}

export function isStable(version: string): boolean {
  const parsed = semver.parse(version);
  return (
    parsed !== null &&
    parsed.prerelease.length === 0 &&
    version ===
      parsed.version + (parsed.build.length ? "+" + parsed.build.join(".") : "")
  );
}

export function validateSelector(selector: string): void {
  if (
    selector !== "latest" &&
    !/^(0|[1-9]\d*)$/.test(selector) &&
    (!isStable(selector) || !/^\d/.test(selector))
  ) {
    throw new CommandError(
      "INVALID_SELECTOR",
      `Invalid MUI selector "${selector}". Use a major, an exact stable version, or latest.`,
    );
  }
}

export function selectMuiVersion(
  selector: string,
  versions: string[],
  latest?: string,
): string {
  validateSelector(selector);
  const candidates = versions.filter(isStable).sort(semver.rcompare);
  const version =
    selector === "latest"
      ? candidates.find((candidate) => candidate === latest)
      : /^\d+$/.test(selector)
        ? candidates.find(
            (candidate) => String(semver.major(candidate)) === selector,
          )
        : candidates.find((candidate) => candidate === selector);
  if (!version) {
    throw new CommandError(
      "VERSION_UNAVAILABLE",
      `MUI selector "${selector}" did not resolve to a published stable version.`,
    );
  }
  return version;
}

export function selectDependencies(
  mui: string,
  metadata: Record<PackageName, PackageVersion[]>,
  tools: { node: string; npm: string },
): Dependencies {
  const conflicts = new Set<string>();
  function record(message: string): false {
    if (conflicts.size < 8) conflicts.add(message);
    return false;
  }

  const candidates = packages.map((name) => {
    const versions = metadata[name].filter(
      ({ version }) => isStable(version) && (name !== core || version === mui),
    );
    return versions
      .sort((a, b) => semver.rcompare(a.version, b.version))
      .filter(({ version, engines }) =>
        (["node", "npm"] as const).every((tool) => {
          const range = engines?.[tool];
          return (
            !range ||
            semver.satisfies(tools[tool], range) ||
            record(
              `${name}@${version} requires ${tool} ${range} (using ${tools[tool]})`,
            )
          );
        }),
      );
  });

  // Search only the fixed direct dependency set. npm resolves transitive
  // dependencies and checks peers outside this set when it creates the lock.
  const selected = new Map<PackageName, PackageVersion>();
  function choose(index: number): boolean {
    if (index === packages.length) return true;
    const name = packages[index];
    for (const candidate of candidates[index]) {
      const runtime = selected.get("react")?.version;
      if (runtime && name === "react-dom" && candidate.version !== runtime)
        continue;
      if (
        runtime &&
        (name === "@types/react" || name === "@types/react-dom") &&
        semver.major(candidate.version) !== semver.major(runtime)
      )
        continue;

      const compatible = [...selected].every(([otherName, other]) => {
        const forward = candidate.peerDependencies?.[otherName];
        const backward = other.peerDependencies?.[name];
        return (
          (!forward ||
            semver.satisfies(other.version, forward) ||
            record(
              `${name}@${candidate.version} requires ${otherName} ${forward}; selected ${other.version}`,
            )) &&
          (!backward ||
            semver.satisfies(candidate.version, backward) ||
            record(
              `${otherName}@${other.version} requires ${name} ${backward}; candidate ${candidate.version}`,
            ))
        );
      });
      if (!compatible) continue;
      selected.set(name, candidate);
      if (choose(index + 1)) return true;
      selected.delete(name);
    }
    return false;
  }

  if (!choose(0)) {
    throw new CommandError(
      "DEPENDENCY_CONFLICT",
      `No compatible stable direct dependencies for ${core}@${mui}.`,
      [...conflicts].join("\n") ||
        "Check package availability, matching React versions, and corresponding React type majors.",
    );
  }
  return Object.fromEntries(
    [...selected].map(([name, { version }]) => [name, version]),
  ) as Dependencies;
}

export async function resolveDependencies(
  selector: string,
  npm: RunNpm,
): Promise<{ dependencies: Dependencies; npmVersion: string }> {
  validateSelector(selector);
  const latest =
    selector === "latest"
      ? npm(["view", core, "dist-tags.latest", "--json"]).then(
          (output) => npmJson(output, core) as string,
        )
      : undefined;
  const [coreMetadata, latestVersion, npmVersion] = await Promise.all([
    readVersions(core, npm),
    latest,
    npm(["--version"]),
  ]);
  const mui = selectMuiVersion(
    selector,
    coreMetadata.map(({ version }) => version),
    latestVersion,
  );
  const entries = await Promise.all(
    packages.map(
      async (name) =>
        [
          name,
          name === core ? coreMetadata : await readVersions(name, npm),
        ] as const,
    ),
  );
  const metadata = Object.fromEntries(entries) as Record<
    PackageName,
    PackageVersion[]
  >;
  return {
    dependencies: selectDependencies(mui, metadata, {
      node: process.version,
      npm: npmVersion,
    }),
    npmVersion,
  };
}

async function readVersions(
  name: PackageName,
  npm: RunNpm,
): Promise<PackageVersion[]> {
  const output = npmJson(
    // Request name as well so npm keeps object output when older releases have no peers or engines.
    await npm([
      "view",
      `${name}@>=0.0.0`,
      "name",
      "version",
      "peerDependencies",
      "engines",
      "--json",
    ]),
    name,
  );
  const records = Array.isArray(output) ? output : [output];
  if (!records.every((entry) => entry && typeof entry.version === "string")) {
    throw new CommandError(
      "REGISTRY_ERROR",
      `Missing version metadata for ${name}`,
    );
  }
  return records;
}
