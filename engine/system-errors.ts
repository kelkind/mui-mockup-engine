export function describeFailure(
  error: unknown,
  operation: string,
  path: string,
) {
  const failure = error as NodeJS.ErrnoException & { dest?: string };
  const code = failure?.code ? ` [${failure.code}]` : "";
  const target = failure?.path ?? path;
  const destination = failure?.dest ? ` -> ${failure.dest}` : "";
  return `${failure?.syscall ?? operation}${code} at ${target}${destination}: ${String(error)}`;
}

export function isSystemFailure(error: unknown) {
  const failure = error as NodeJS.ErrnoException | undefined;
  return (
    typeof failure?.syscall === "string" ||
    failure?.code === "EPERM" ||
    failure?.code === "EACCES"
  );
}
