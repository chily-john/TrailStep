import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FORBIDDEN = [
  /trailstep/iu,
  /factory-arch/u,
  /\.trailstep/u,
  /(?<!\.)mountain\/(?:flows|arch|trailstep-policy)/u,
  /engine\/(?:core|cli|authoring|dashboard|trailtest|mcp|provider-[a-z]+)/u,
  /create-flows/iu,
  /report-trees/iu,
  /cli-tree/iu,
  /core-trees/iu,
  /factory\//u,
  /packages\/core/u,
  /\bcore pilot\b/iu,
  /\bpath-resolution\b/u,
  /\bconfig-write\b/u,
  /\bterminal-state\b/u,
  /\battempt-accounting\b/u,
  /\bschema-version\b/u,
  /\brun-identity\b/u,
  /\brunStatePath\b/u,
  /\bbranchStatePath\b/u,
  /\bdefaultRunsRoot\b/u,
  /\bmutateConfigScopes?\b/u,
  /\bisLifecycleReopenEvent\b/u,
  /\bselectCurrentLifecycleCycle\b/u,
  /\battemptBudget\b/u,
  /\bRUN_STATE_SCHEMA_VERSION\b/u,
  /\bvalidateRunIdentifier\b/u,
];

/**
 * The shared changed-lane environment variable contract the generic CLI reads
 * for base selection. Allowing this exact token keeps the name single-sourced
 * with `scripts/changed-lane.ts` while every other repository string stays
 * forbidden.
 */
const SHARED_ENV_CONTRACTS = ["TRAILSTEP_CHANGED_BASE"] as const;

const TRAILSTEP_RULE_IDENTIFIERS = [
  "path-resolution",
  "config-write",
  "terminal-state",
  "attempt-accounting",
  "schema-version",
  "run-identity",
  "runStatePath",
  "branchStatePath",
  "defaultRunsRoot",
  "mutateConfigScopes",
  "mutateConfigScope",
  "isLifecycleReopenEvent",
  "selectCurrentLifecycleCycle",
  "attemptBudget",
  "RUN_STATE_SCHEMA_VERSION",
  "validateRunIdentifier",
] as const;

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
  return files.flatMap(({ file, source }) => {
    const scrubbed = SHARED_ENV_CONTRACTS.reduce(
      (text, token) => text.split(token).join(""),
      source,
    );
    return FORBIDDEN.filter((pattern) => pattern.test(scrubbed)).map(
      (pattern) => `${file}: ${pattern}`,
    );
  });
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

  it("catches planted repository strings (non-vacuous guard)", () => {
    const samples: readonly { readonly label: string; readonly source: string }[] = [
      { label: "trailstep", source: 'export const where = "trailstep";\n' },
      { label: "factory-arch", source: 'export const where = "factory-arch";\n' },
      { label: ".trailstep", source: 'export const where = ".trailstep/runs";\n' },
      { label: "mountain/flows", source: 'export const where = "mountain/flows/x.ts";\n' },
      { label: "engine/core", source: 'export const where = "engine/core/src";\n' },
      { label: "create-flows", source: 'export const where = "create-flows-tree.ts";\n' },
      { label: "report-trees", source: 'export const where = "report-trees.ts";\n' },
      { label: "cli-tree", source: 'export const where = "cli-tree.ts";\n' },
      { label: "core-trees", source: 'export const where = "core-trees.ts";\n' },
      { label: "factory/", source: 'export const where = "factory/legacy.ts";\n' },
      { label: "packages/core", source: 'export const where = "packages/core/src";\n' },
      { label: "core pilot", source: "// the core pilot declares one\n" },
    ];
    for (const sample of samples) {
      expect(violations([{ file: "probe.ts", source: sample.source }]), sample.label).not.toEqual(
        [],
      );
    }
    for (const identifier of TRAILSTEP_RULE_IDENTIFIERS) {
      expect(
        violations([{ file: "probe.ts", source: `export const probe = "${identifier}";\n` }]),
        identifier,
      ).not.toEqual([]);
    }
    expect(
      violations([{ file: "probe.ts", source: 'export const clean = "app/src/core";\n' }]),
    ).toEqual([]);
    expect(
      violations([{ file: "probe.ts", source: 'export const env = "TRAILSTEP_CHANGED_BASE";\n' }]),
    ).toEqual([]);
    expect(
      violations([
        {
          file: "probe.ts",
          source: 'export const env = "TRAILSTEP_CHANGED_BASE";\nexport const pkg = "trailstep";\n',
        },
      ]),
    ).not.toEqual([]);
  });
});
