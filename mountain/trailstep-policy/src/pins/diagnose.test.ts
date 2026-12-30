import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";
import type { ArchRegistry } from "../manifest.js";
import { diagnosePinDrift, renderPinDriftReport } from "./diagnose.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const LAUNCHER = join(REPO_ROOT, "mountain/trailstep-policy/launch.mjs");

const createdRoots: string[] = [];

afterEach(() => {
  for (const root of createdRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function manifestFixture(overrides: Record<string, unknown>): ArchRegistry {
  return {
    schemaVersion: 1,
    rules: {},
    ruleOrder: [],
    budgets: {},
    conventions: {},
    docUri: "viking://fixture",
    trees: [
      { id: "core", root: "engine/core", layer: "runtime", gate: "block" },
      { id: "flows", root: "mountain/flows", layer: "mountain", gate: "block" },
    ],
    ...overrides,
  } as unknown as ArchRegistry;
}

function writeRepoFile(root: string, relativePath: string, content: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

describe("manifest/pin drift diagnostics", () => {
  it("reports changed manifest fields, changed/added/removed trees and affected pin files", () => {
    const base = manifestFixture({});
    const current = manifestFixture({
      rules: { G1: { severity: "strict", anchor: "G1", fix: "fix" } },
      trees: [
        { id: "core", root: "engine/core", layer: "runtime", gate: "report" },
        { id: "policy", root: "mountain/policy", layer: "policy", gate: "block" },
      ],
    });

    const report = diagnosePinDrift("HEAD", base, current);

    expect(report.drifted).toBe(true);
    expect(report.changedFields).toEqual(["rules"]);
    expect(report.trees).toEqual([
      { treeId: "core", status: "changed", changedFields: ["gate"] },
      { treeId: "flows", status: "removed", changedFields: ["gate", "id", "layer", "root"] },
      { treeId: "policy", status: "added", changedFields: ["gate", "id", "layer", "root"] },
    ]);
    expect(report.affectedFiles).toEqual([
      "mountain/trailstep-policy/src/artifacts/prompt.test.ts",
      "mountain/trailstep-policy/src/artifacts/skill.test.ts",
      "mountain/trailstep-policy/src/cli-report.test.ts",
      "mountain/trailstep-policy/src/manifest-validation.test.ts",
      "mountain/trailstep-policy/src/manifest.test.ts",
      "mountain/trailstep-policy/src/policy-pin.test.ts",
      "mountain/trailstep-policy/src/repo/portable-arch-cli.test.ts",
      "mountain/trailstep-policy/src/scorecard.test.ts",
      "mountain/trailstep-policy/src/trees.test.ts",
    ]);
    const rendered = renderPinDriftReport(report);
    expect(rendered).toContain("Changed manifest fields: rules");
    expect(rendered).toContain("Tree core (changed): gate");
    expect(rendered).toContain("Affected files:");
    expect(rendered).toContain("mountain/trailstep-policy/src/policy-pin.test.ts");
  });

  it("reports no drift with empty fields and affected files for identical snapshots", () => {
    const snapshot = manifestFixture({});
    const report = diagnosePinDrift("HEAD", snapshot, snapshot);

    expect(report).toEqual({
      baseRef: "HEAD",
      changedFields: [],
      trees: [],
      affectedFiles: [],
      drifted: false,
    });
    expect(renderPinDriftReport(report)).toBe("No manifest/pin drift against HEAD.\n");
  });

  it("never writes the manifest, allowlist, policy source or tests when run through the launcher", () => {
    const root = mkdtempSync(join(tmpdir(), "trailstep-pin-diagnose-"));
    createdRoots.push(root);
    writeRepoFile(root, "package.json", '{"name":"fixture-root","private":true}\n');
    writeRepoFile(root, "pnpm-workspace.yaml", 'packages: ["engine/*"]\n');
    const baseManifest = JSON.stringify(
      {
        schemaVersion: 1,
        rules: {},
        ruleOrder: [],
        budgets: {},
        conventions: {},
        docUri: "viking://fixture",
        trees: [{ id: "core", root: "engine/core", layer: "runtime", gate: "block" }],
      },
      null,
      2,
    );
    const currentManifest = JSON.stringify(
      {
        schemaVersion: 1,
        rules: { G1: { severity: "strict", anchor: "G1", fix: "fix" } },
        ruleOrder: ["G1"],
        budgets: {},
        conventions: {},
        docUri: "viking://fixture",
        trees: [{ id: "core", root: "engine/core", layer: "runtime", gate: "report" }],
      },
      null,
      2,
    );
    writeRepoFile(root, ".mountain/arch.manifest.json", baseManifest);
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Pin Diagnose Test",
      GIT_AUTHOR_EMAIL: "pin@example.test",
      GIT_COMMITTER_NAME: "Pin Diagnose Test",
      GIT_COMMITTER_EMAIL: "pin@example.test",
    };
    for (const args of [
      ["init", "-q"],
      ["add", ".mountain/arch.manifest.json", "package.json", "pnpm-workspace.yaml"],
      ["commit", "-q", "-m", "base manifest"],
    ]) {
      const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv });
      expect(result.status, result.stderr).toBe(0);
    }
    writeRepoFile(root, ".mountain/arch.manifest.json", currentManifest);
    writeRepoFile(root, "dead-code.allowlist.json", "[]\n");
    writeRepoFile(root, "mountain/trailstep-policy/src/pins/diagnose.ts", "// policy\n");
    writeRepoFile(root, "mountain/trailstep-policy/src/pins/diagnose.test.ts", "// test\n");

    const before = {
      manifest: readFileSync(join(root, ".mountain/arch.manifest.json"), "utf8"),
      allowlist: readFileSync(join(root, "dead-code.allowlist.json"), "utf8"),
      policy: readFileSync(join(root, "mountain/trailstep-policy/src/pins/diagnose.ts"), "utf8"),
      test: readFileSync(join(root, "mountain/trailstep-policy/src/pins/diagnose.test.ts"), "utf8"),
      entries: readdirSync(root).sort(),
    };

    const result = spawnSync(process.execPath, [LAUNCHER, "--diagnose-pins"], {
      cwd: root,
      encoding: "utf8",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Manifest/pin drift against HEAD:");
    expect(result.stdout).toContain("Changed manifest fields: ruleOrder, rules");
    expect(result.stdout).toContain("Tree core (changed): gate");
    expect(result.stdout).toContain("mountain/trailstep-policy/src/policy-pin.test.ts");
    expect(readFileSync(join(root, ".mountain/arch.manifest.json"), "utf8")).toBe(before.manifest);
    expect(readFileSync(join(root, "dead-code.allowlist.json"), "utf8")).toBe(before.allowlist);
    expect(readFileSync(join(root, "mountain/trailstep-policy/src/pins/diagnose.ts"), "utf8")).toBe(
      before.policy,
    );
    expect(
      readFileSync(join(root, "mountain/trailstep-policy/src/pins/diagnose.test.ts"), "utf8"),
    ).toBe(before.test);
    expect(readdirSync(root).sort()).toEqual(before.entries);
  });
});
