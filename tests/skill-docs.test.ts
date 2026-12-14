import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const docs = [
  "SKILL.md",
  ...readdirSync("references")
    .filter((file) => file.endsWith(".md"))
    .map((file) => `references/${file}`),
];

describe("skill workflow references", () => {
  it.each(docs)("resolves relative links in %s", (file) => {
    const content = readFileSync(file, "utf8");
    for (const [, path, anchor] of content.matchAll(
      /\]\(([^\s)#]*)(?:#([^\s)]+))?\)/g,
    )) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(path)) continue;
      const target = path ? resolve(dirname(file), path) : file;
      expect(existsSync(target), `${file} → ${path}`).toBe(true);
      if (!anchor || !target.endsWith(".md")) continue;
      const headings = [
        ...readFileSync(target, "utf8").matchAll(/^#{1,6} (.+)$/gm),
      ].map(([, heading]) =>
        heading
          .toLowerCase()
          .replace(/[^a-z0-9 -]/g, "")
          .replace(/ /g, "-"),
      );
      expect(headings, `${file} → ${path}#${anchor}`).toContain(anchor);
    }
  });
});
