import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { tmpProject } from "@trailstep/trailtest";

import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(
  new URL("../../../../../../scripts/arch-inventory.ts", import.meta.url),
);
const repoRoot = fileURLToPath(new URL("../../../../../..", import.meta.url));

async function runInventory(cwd = repoRoot): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, [scriptPath], {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

interface InventoryFact {
  readonly name: string;
  readonly artifact: string;
  readonly writers: readonly string[];
  readonly readers: readonly string[];
}

interface InventoryRuleHome {
  readonly rule: string;
  readonly home: string;
}

describe("scripts/arch-inventory.ts", () => {
  it("exists at the repo-local path the inventory step expects", () => {
    expect(existsSync(scriptPath)).toBe(true);
  });

  it("emits byte-identical JSON for the same tree", async () => {
    const first = await runInventory();
    const second = await runInventory();
    expect(second).toBe(first);
  });

  it("publishes the absent G7, recomputed analyzed roots, declared facts and rule homes", async () => {
    const inventory = JSON.parse(await runInventory()) as {
      readonly analyzedRoots: readonly string[];
      readonly rules: readonly { readonly id: string; readonly owner: string }[];
      readonly facts: readonly InventoryFact[];
      readonly ruleHomes: readonly InventoryRuleHome[];
      readonly durableArtifacts: readonly { readonly name: string }[];
      readonly docAnchors: readonly string[];
    };

    expect(inventory.analyzedRoots.length).toBeGreaterThan(0);
    expect(inventory.rules.find((rule) => rule.id === "G7")).toMatchObject({ owner: "knip" });
    expect(inventory.durableArtifacts.map((artifact) => artifact.name)).toContain("events.jsonl");
    expect(inventory.facts.map((fact) => fact.name)).toContain("run events");
    // D5 added the single step-output writer seam in step-artifacts.ts; the manifest
    // declares that one writer rather than the two former call sites.
    expect(inventory.facts.find((fact) => fact.name === "step output")?.writers).toEqual([
      "packages/core/src/internal/run-store/artifacts/step-artifacts.ts",
    ]);
    expect(inventory.facts.find((fact) => fact.name === "wait answer")?.writers).toEqual([
      "packages/core/src/internal/run-store/artifacts/wait-artifacts.ts",
    ]);
    expect(inventory.ruleHomes.find((home) => home.rule === "config-write")?.home).toBe(
      "packages/cli/src/internal/project/config/transaction.ts",
    );
    expect(inventory.docAnchors).toContain("§11.2 C-4");
  });

  it("emits the explicit fallback when the manifest declares no facts", async () => {
    const root = tmpProject("trailstep-inventory-fallback-");
    const files: Record<string, string> = {
      "package.json": '{"name":"fallback-fixture","private":true}\n',
      "pnpm-workspace.yaml": 'packages:\n  - "factory/*"\n',
      "factory/arch/package.json": '{"name":"@trailstep/factory-arch","private":true}\n',
      "factory/arch/src/arch/manifest.ts":
        'export const manifest = { ranks: [], unrankedGroups: [], typeOnlyFamilies: [], ruleOrder: [], rules: {}, docUri: "fixture", budgets: {} };\n',
    };
    for (const [relative, content] of Object.entries(files)) {
      const target = join(root, relative);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }

    const inventory = JSON.parse(await runInventory(root)) as {
      readonly schemaVersion: number;
      readonly facts: readonly InventoryFact[];
      readonly ruleHomes: readonly InventoryRuleHome[];
      readonly durableArtifacts: readonly { readonly name: string; readonly source: string }[];
    };

    expect(inventory.schemaVersion).toBe(1);
    expect(inventory.facts).toEqual([]);
    expect(inventory.ruleHomes).toEqual([]);
    expect(inventory.durableArtifacts).toEqual([
      { name: "durable artifacts undeclared", source: "fallback" },
    ]);
  });
});
