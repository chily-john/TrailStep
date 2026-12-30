// Regenerates every tracked generated artifact from its single source:
// - the architecture skill and mechanical-rule prompt from the manifest
// - the CLI command blocks from the single command catalog
// Single-file and node:-builtins only (no relative imports) per the scripts/ contract.

import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const steps = [
  {
    label: "architecture skill",
    cwd: repoRoot,
    args: [
      "mountain/trailstep-policy/launch.mjs",
      "--emit-skill",
      ".agents/skills/trailstep-architecture/SKILL.md",
    ],
  },
  {
    label: "architecture prompt",
    cwd: repoRoot,
    args: [
      "mountain/trailstep-policy/launch.mjs",
      "--emit-prompt",
      "mountain/flows/src/shared/architecture-context/architecture-rules.md",
    ],
  },
  {
    label: "CLI command docs",
    cwd: join(repoRoot, "engine", "cli"),
    args: ["--import", "tsx", "src/internal/command-contract/usage-sync.ts"],
  },
] as const;

for (const step of steps) {
  const result = spawnSync(process.execPath, [...step.args], {
    cwd: step.cwd,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error !== undefined) {
    console.error(`arch:sync: ${step.label} failed to start: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(
      `arch:sync: ${step.label} failed (exit ${result.status ?? `signal ${result.signal ?? "unknown"}`}).`,
    );
    process.exit(result.status ?? 1);
  }
}

console.log("arch:sync: generated artifacts are in sync.");
