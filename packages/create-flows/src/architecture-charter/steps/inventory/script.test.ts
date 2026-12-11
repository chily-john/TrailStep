import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(
  new URL("../../../../../../scripts/arch-inventory.ts", import.meta.url),
);
const repoRoot = fileURLToPath(new URL("../../../../../..", import.meta.url));

async function runInventory(): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, [scriptPath], {
    cwd: repoRoot,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

describe.skipIf(!existsSync(scriptPath))("scripts/arch-inventory.ts", () => {
  it("emits byte-identical JSON for the same tree", async () => {
    const first = await runInventory();
    const second = await runInventory();
    expect(second).toBe(first);
  });

  it("publishes the absent G7 and recomputed analyzed roots", async () => {
    const inventory = JSON.parse(await runInventory()) as {
      readonly analyzedRoots: readonly string[];
      readonly rules: readonly { readonly id: string; readonly owner: string }[];
      readonly durableArtifacts: readonly { readonly name: string }[];
      readonly docAnchors: readonly string[];
    };

    expect(inventory.analyzedRoots.length).toBeGreaterThan(0);
    expect(inventory.rules.find((rule) => rule.id === "G7")).toMatchObject({ owner: "knip" });
    expect(inventory.durableArtifacts.map((artifact) => artifact.name)).toContain("events.jsonl");
    expect(inventory.docAnchors).toContain("§11.2 C-4");
  });
});
