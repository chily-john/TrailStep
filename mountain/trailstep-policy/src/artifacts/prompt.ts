/**
 * The generated mechanical-rule prompt snippet (W2).
 *
 * Delegates cannot rely on a repo skill: provider skill flags are not portable
 * across pi, Claude, Codex and Gemini. `create-flows` therefore carries this
 * snippet as committed prompt source, and the policy pack generates it from the
 * consumer manifest so the rule list, fix recipes and budgets cannot drift.
 *
 * The returned text is deterministic and self-contained: no timestamps, no
 * absolute paths, stable rule ordering from `manifest.ruleOrder`. It states the
 * universal method and keeps TrailStep's `pnpm` commands as the example; the
 * project's own `.mountain/README.md` owns the actual gate commands when
 * they differ.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ArchManifest, RuleSpec } from "../manifest.js";

/**
 * The one sanctioned copy of the artifact. It lives in `create-flows` because
 * that package injects it into its prompts and must compile without any
 * dependency on `mountain/arch`.
 */
export const PROMPT_ARTIFACT_PATH =
  "mountain/flows/src/shared/architecture-context/architecture-rules.md";

/** The absolute artifact path inside `repoRoot`. */
export function promptArtifactPath(repoRoot: string): string {
  return path.join(repoRoot, ...PROMPT_ARTIFACT_PATH.split("/"));
}

/** The committed artifact's text (the drift guard's comparison side). */
export function readCommittedPrompt(repoRoot: string): string {
  return readFileSync(promptArtifactPath(repoRoot), "utf8");
}

function rulesWithSeverity(manifest: ArchManifest, severity: RuleSpec["severity"]) {
  return manifest.ruleOrder.filter((rule) => manifest.rules[rule]?.severity === severity);
}

/** Renders the artifact. The exact file content, trailing newline included. */
export function renderPrompt(manifest: ArchManifest): string {
  const strict = rulesWithSeverity(manifest, "strict");
  const width = manifest.budgets.folderWidth;
  const lines = manifest.budgets.fileLines;
  return [
    "## Architecture gate (mechanical rules)",
    "",
    "These rules are the universal method. This project's `.mountain/README.md` owns how they",
    "apply here and its gate commands, when they differ from the TrailStep examples below.",
    "",
    "### Commands",
    "",
    "- `pnpm arch:check --changed` — the fast gate: checks only the files this change touches.",
    "- `pnpm arch:check --check` — the full-tree gate: exits 1 on any strict violation; regenerate generated artifacts with `pnpm arch:sync`.",
    "- `pnpm arch:explain <rule>` — one rule's severity, anchor and fix recipe.",
    "- `pnpm verify:quick` — changed-file lint plus `arch:check --changed`; fixed alias that forwards no `--base` (set `TRAILSTEP_CHANGED_BASE`/`GITHUB_BASE_REF` or run the changed-lane/arch commands directly); not a typecheck substitute.",
    "- `pnpm verify` — the full gate (lint, typecheck, `arch:check --check`, package checks, fast tests); run it before done.",
    "",
    "### Strict rules (these block)",
    "",
    ...strict.map((rule) => `- \`${rule}\` — ${manifest.rules[rule]?.fix ?? rule}`),
    "",
    "### Budgets",
    "",
    `- Owner folder: ${width.owner.gate} logical children (production files and subfolders; colocated tests never count).`,
    `- Band root: ${width.bandRoot.gate} logical children.`,
    `- File: ${lines.limit} lines.`,
    "",
    "Report-only and review-set rules stay visible in the report but never block; severity lives in",
    `the manifest, never in a flag. Normative source: \`${manifest.docUri}\` — read it; never restate it.`,
    "",
  ].join("\n");
}

/** Renders and writes the artifact, creating its directory. Returns the byte length. */
export function writePrompt(manifest: ArchManifest, filePath: string): number {
  const text = renderPrompt(manifest);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, text, "utf8");
  return Buffer.byteLength(text, "utf8");
}
