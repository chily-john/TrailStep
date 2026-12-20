import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FORBIDDEN = [
  /trailstep/iu,
  /factory-arch/u,
  /\.trailstep/u,
  /mountains\/(?:flows|sub-agents|arch|trailstep-policy)/u,
  /engine\/(?:core|cli|authoring|dashboard|trailtest)/u,
];

function walk(directory: string, base: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "dist" || entry.name === "node_modules") continue;
      found.push(...walk(absolute, base));
    } else if (
      (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) ||
      entry.name === "launch.mjs" ||
      entry.name === "typescript-loader.mjs"
    ) {
      found.push(relative(base, absolute).split("\\").join("/"));
    }
  }
  return found.sort();
}

function violations(files: readonly { file: string; source: string }[]): string[] {
  return files.flatMap(({ file, source }) =>
    FORBIDDEN.filter((pattern) => pattern.test(source)).map((pattern) => `${file}: ${pattern}`),
  );
}

describe("generic checker package source guard", () => {
  it("has zero TrailStep repository strings in production sources and launchers", () => {
    const files = walk(join(PACKAGE_ROOT, "src"), PACKAGE_ROOT).concat([
      "launch.mjs",
      "typescript-loader.mjs",
    ]);
    expect(files.length).toBeGreaterThanOrEqual(40);
    expect(files).toContain("src/cli/cli.ts");
    expect(files).toContain("launch.mjs");
    const sources = files.map((file) => ({
      file,
      source: readFileSync(join(PACKAGE_ROOT, file), "utf8"),
    }));
    expect(violations(sources)).toEqual([]);
  });

  it("catches a planted repository string (non-vacuous guard)", () => {
    expect(
      violations([{ file: "probe.ts", source: 'export const where = "engine/core/src";\n' }]),
    ).toEqual(["probe.ts: /engine\\/(?:core|cli|authoring|dashboard|trailtest)/u"]);
  });
});
