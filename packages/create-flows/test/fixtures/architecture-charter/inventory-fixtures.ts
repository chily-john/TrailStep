import type { ArchitectureInventory } from "../../../src/architecture-charter/shared/shared.js";

/**
 * A small, deterministic inventory used by the coverage tests. It deliberately
 * models the two things the 2026-12-01 charter missed: a rank-3 `evidence`
 * target group that has no current folder, and a delegated `G7` the manifest
 * does not encode.
 */
export function fixtureInventory(): ArchitectureInventory {
  return {
    schemaVersion: 1,
    packages: [
      {
        name: "@fx/core",
        path: "packages/core",
        private: true,
        exports: ["."],
        workspaceDependencies: [],
      },
      {
        name: "@fx/cli",
        path: "packages/cli",
        private: true,
        exports: ["."],
        workspaceDependencies: ["@fx/core"],
      },
      {
        name: "@fx/private-tool",
        path: "packages/private-tool",
        private: true,
        exports: [],
        workspaceDependencies: [],
      },
    ],
    manifest: {
      docUri: "viking://resources/trailstep/docs/architecture/codebase-architecture.md",
      ranks: [
        {
          rank: 0,
          docGroups: ["json", "contracts"],
          forbiddenPeers: [],
          groups: [
            { name: "json", root: "packages/core/src/json", targetGroup: "json" },
            {
              name: "contracts",
              root: "packages/core/src/contracts",
              targetGroup: "contracts",
            },
          ],
        },
        {
          rank: 2,
          docGroups: ["providers", "run-store"],
          forbiddenPeers: [{ from: "providers", to: "run-store" }],
          groups: [
            {
              name: "run-store",
              root: "packages/core/src/internal/run-store",
              targetGroup: "run-store",
            },
          ],
        },
        {
          rank: 3,
          docGroups: ["execution", "evidence"],
          forbiddenPeers: [{ from: "execution", to: "evidence" }],
          groups: [
            {
              name: "execution",
              root: "packages/core/src/internal/execution",
              targetGroup: "execution",
            },
          ],
        },
      ],
      unrankedGroups: [
        {
          name: "deprecations",
          root: "packages/core/src/deprecations",
          targetGroup: "deprecations",
        },
      ],
      typeOnlyFamilies: ["packages/core/src/contracts/events"],
    },
    rules: [
      {
        id: "G1",
        severity: "strict",
        owner: "checker",
        implemented: true,
        source: "manifest",
        anchor: "G1 | Group cycles",
      },
      {
        id: "G2",
        severity: "strict",
        owner: "checker",
        implemented: true,
        source: "manifest",
        anchor: "G2 | Upward imports",
      },
      {
        id: "G7",
        severity: "strict",
        owner: "knip",
        implemented: false,
        source: "delegated",
        anchor: "G7 | Unbacked public exports",
      },
      {
        id: "S-3",
        severity: "review",
        owner: "checker",
        implemented: false,
        source: "manifest",
        anchor: "files are either pure type re-exports or thin wrappers over an",
      },
      {
        id: "C-4",
        severity: "doc",
        owner: "doc",
        implemented: false,
        source: "doc",
      },
    ],
    docRules: ["P-1", "G-1", "G-7", "S-3", "C-4", "T-4"],
    // Synthetic inventory data, not a current budget reference: the 2026-12-08
    // G5 amendment moved the budget to production children with owner 8 / band
    // root 12. Recorded charter transcripts under shared/fixtures/recorded are
    // historical and must not be rewritten.
    scorecard: {
      present: true,
      path: ".trailstep/arch/architecture-scorecard.json",
      schemaVersion: 1,
      files: { total: 10, production: 8, tests: 2 },
      edges: { total: 12 },
      resolutionErrors: 0,
      rules: { G1: { violations: 0 } },
      metrics: { folderWidth: { max: 3 } },
    },
    analyzedRoots: ["packages/core/src"],
    analyzedPackages: ["@fx/core"],
    durableArtifacts: [
      { name: "events.jsonl", source: "run-store artifact paths" },
      { name: "track.json", source: "run-store artifact paths" },
      { name: "run.lock", source: "run-store artifact paths" },
    ],
    docAnchors: ["§1.2", "§2.2", "§8.1", "§9", "§11.2 C-4", "§13"],
    wiring: {
      ci: { present: true, path: ".github/workflows/ci.yml", archCheck: true },
      knip: { present: true, path: "knip.jsonc", wired: false },
      eventsContract: {
        present: true,
        path: "packages/core/src/contracts/events/events.types.ts",
      },
    },
  };
}
