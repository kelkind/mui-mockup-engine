import { lstat } from "node:fs/promises";
import { dirname } from "node:path";
import { vi } from "vitest";

export function linkMetadata<T extends object>(entry: T): T {
  return Object.assign(entry, {
    isSymbolicLink: () => true,
    isDirectory: () => false,
    isFile: () => false,
  });
}

export async function withMockLink(path: string, check: () => Promise<void>) {
  const mock = vi.mocked(lstat);
  const original = mock.getMockImplementation()!;
  const entry = linkMetadata(await original(dirname(path)));
  await mock.withImplementation(
    (...args) =>
      args[0] === path ? Promise.resolve(entry) : original(...args),
    check,
  );
}
