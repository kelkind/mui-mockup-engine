import { realpath } from "node:fs/promises";
import path from "node:path";

type PathRules = Pick<typeof path, "relative" | "isAbsolute" | "sep">;

function descendant(relativePath: string, rules: PathRules) {
  return (
    relativePath !== "" &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${rules.sep}`) &&
    !rules.isAbsolute(relativePath)
  );
}

// For paths already in the same representation. Resolve existing paths
// through canonicalContainment when aliases or filesystem links may differ.
export function includesPath(directory: string, entry: string) {
  return descendant(path.relative(directory, entry), path);
}

export async function canonicalContainment(
  expectedDirectory: string,
  resolvedEntry: string,
  canonicalize: (name: string) => Promise<string> = realpath,
  rules: PathRules = path,
) {
  // Use the same native realpath implementation for both operands.
  // Node's non-native realpathSync can retain Windows short-name components.
  const [canonicalDirectory, canonicalEntry] = await Promise.all([
    canonicalize(expectedDirectory),
    canonicalize(resolvedEntry),
  ]);
  const relative = rules.relative(canonicalDirectory, canonicalEntry);
  return {
    expectedDirectory,
    canonicalDirectory,
    resolvedEntry,
    canonicalEntry,
    relative,
    inside: descendant(relative, rules),
  };
}
