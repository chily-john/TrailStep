import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = dirname(fileURLToPath(import.meta.url));
const FORBIDDEN = [
  /trailstep/iu,
  /factory-arch/u,
  /\.trailstep/u,
  /mountains\/(?:flows|sub-agents|arch|trailstep-policy)/u,
  /engine\/(?:core|cli|authoring|dashboard|trailtest)/u,
];

function isTest(file: string): boolean {
  return file.endsWith(".test.ts");
}

function walk(directory: string, base = directory): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "dist" || entry.name === "node_modules") continue;
      found.push(...walk(absolute, base));
    } else if (entry.name.endsWith(".ts") && !isTest(entry.name)) {
      found.push(relative(base, absolute).split("\\").join("/"));
    }
  }
  return found.sort();
}

function violations(sources: readonly { file: string; source: string }[]) {
  return sources.flatMap(({ file, source }) =>
    FORBIDDEN.filter((pattern) => pattern.test(source)).map((pattern) => `${file}: ${pattern}`),
  );
}

describe("generic policy package source guard", () => {
  it("has zero TrailStep repository strings in non-test sources", () => {
    const files = walk(SOURCE_ROOT);
    expect(files.length).toBeGreaterThanOrEqual(8);
    expect(files).toContain("schema/manifest.ts");
    const sources = files.map((file) => ({
      file,
      source: readFileSync(join(SOURCE_ROOT, file), "utf8"),
    }));
    expect(violations(sources)).toEqual([]);
  });

  it("fails a planted repository string in a temp tree", () => {
    const root = mkdtempSync(join(tmpdir(), "policy-portability-"));
    try {
      writeFileSync(join(root, "bad.ts"), 'export const where = "engine/core/src";\n', "utf8");
      expect(
        violations([{ file: "bad.ts", source: readFileSync(join(root, "bad.ts"), "utf8") }]),
      ).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
