/**
 * The generated agent skill (Story 110, rev 4 decision 5).
 *
 * One text, derived from the manifest: the command contracts, the state
 * contract, and every strict rule's ID + one-line fix recipe. Nothing about a
 * rule is written here — the rule list, the fix text, the severity split, and
 * the budgets all come from `manifest`. Adding, removing, or re-severitising a
 * rule therefore changes this file's output, which is what the drift guard
 * (`skill.test.ts`) pins against the committed artifact.
 *
 * What this file MAY write by hand: command surfaces and their contracts (they
 * are not rule text), the recovery loop, the pointer to the normative doc, and
 * the rule-authority/routing section (it names which document governs and in
 * what order, never rule text). What it may NOT write by hand: rule IDs, rule
 * prose, severities, budgets.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ArchRegistry, RuleId, RuleSpec } from "../manifest.js";

/**
 * The one sanctioned copy of the artifact, repo-relative and `/`-separated.
 *
 * Choice (recorded in the Story 110 completion record): `.agents/skills/<name>/
 * SKILL.md` is the Agent Skills project location this repo's harness discovers
 * from the working directory up to the repository root. On this tree `.agents/`
 * did not exist at all — neither a directory nor a symlink into user config —
 * so creating it is a real, repo-visible directory, never a write through a
 * symlink. It is also not gitignored, so the artifact is committable and the
 * drift guard can read it from a clean checkout.
 */
export const SKILL_ARTIFACT_PATH = ".agents/skills/trailstep-architecture/SKILL.md";

/**
 * The variable text of the rule-authority section: routing to the project's own
 * record, and what wins on an apparent conflict. Both fields are parameters
 * only so `skill.test.ts` can prove the section is rendered rather than baked
 * into the artifact; production callers use these defaults.
 */
interface ProjectArchitectureGuidance {
  /** Project-relative entry point to the project's application of the rules. */
  readonly entryPoint: string;
  /** The precedence statement, wrapped to render on the bullet's second line. */
  readonly precedence: string;
}

export const PROJECT_ARCHITECTURE_GUIDANCE: ProjectArchitectureGuidance = {
  entryPoint: ".mountain/README.md",
  precedence: [
    "the universal rule wins: raise the conflict as a finding,",
    "  not as licence to follow the project's version. Amending a rule is its own process.",
  ].join("\n"),
};

/** The absolute artifact path inside `repoRoot`. */
export function skillArtifactPath(repoRoot: string): string {
  return path.join(repoRoot, ...SKILL_ARTIFACT_PATH.split("/"));
}

/** The committed artifact's text (the drift guard's comparison side). */
export function readCommittedSkill(repoRoot: string): string {
  return readFileSync(skillArtifactPath(repoRoot), "utf8");
}

function rulesWithSeverity(manifest: ArchRegistry, severity: RuleSpec["severity"]): RuleId[] {
  return manifest.ruleOrder.filter((rule) => manifest.rules[rule]?.severity === severity);
}

function ruleList(manifest: ArchRegistry): string[] {
  return rulesWithSeverity(manifest, "strict").map(
    (rule) => `- \`${rule}\` — ${manifest.rules[rule]?.fix ?? rule}`,
  );
}

function inlineRuleList(manifest: ArchRegistry, severity: RuleSpec["severity"]): string {
  const rules = rulesWithSeverity(manifest, severity);
  return rules.length === 0 ? "none" : rules.map((rule) => `\`${rule}\``).join(", ");
}

/**
 * The authority/routing section. It adds no rule text: it says that the rules
 * above are the universal method, that the project's `.mountain/` record is
 * their application here, and which side wins if they ever disagree.
 */
function projectArchitectureLines(guidance: ProjectArchitectureGuidance): string[] {
  const directory = path.posix.dirname(guidance.entryPoint);
  return [
    "## Rule authority and this project",
    "",
    "- The rules in this skill — the G/S/V/N/M/T set, their severities, fix recipes and",
    "  budgets — are the universal architecture methodology every agent must apply. Their",
    "  normative source remains the single home named in the recovery loop below.",
    `- When the project publishes an \`${directory}/\` directory, \`${guidance.entryPoint}\` is`,
    "  the entry point to how the rules apply here: its charter, decisions and open",
    "  questions record the project-specific nuances. It is not a competing methodology,",
    "  and it never relaxes a strict rule.",
    `- If the two appear to conflict, ${guidance.precedence}`,
    "",
  ];
}

/**
 * Renders the artifact. The returned text is the exact file content, trailing
 * newline included, so the drift guard is a byte comparison with no trimming.
 */
export function renderSkill(
  manifest: ArchRegistry,
  guidance: ProjectArchitectureGuidance = PROJECT_ARCHITECTURE_GUIDANCE,
): string {
  const width = manifest.budgets.folderWidth;
  const lines = manifest.budgets.fileLines;
  return [
    "---",
    "name: trailstep-architecture",
    "description: Recover from TrailStep architecture gate violations. Use when `pnpm arch:check --check` or `pnpm arch:check --changed` reports a violation, when a diagnostic names a G, S, V, N, M, or T rule, or before declaring architecture-affecting work done.",
    "---",
    "",
    "# TrailStep architecture gate",
    "",
    "<!-- GENERATED by mountain/trailstep-policy/src/artifacts/skill.ts from the consumer manifest .mountain/arch.manifest.json.",
    "     Do not edit this file: change the manifest, then regenerate with",
    "     `pnpm arch:sync` (or `pnpm arch:check --emit-skill <path>`). The drift test fails otherwise. -->",
    "",
    "## Commands",
    "",
    "- `pnpm arch:check --changed` — the fast gate. Checks only the files this change touches",
    "  against the strict set in the trees those files belong to; exits 1 with one diagnostic per",
    "  violation in a `gate: block` tree, each carrying its fix recipe.",
    "- `pnpm arch:check --check` — the full-tree gate. Writes the scorecard, prints every",
    "  tree's diagnostics, and exits 1 when a `gate: block` tree is red.",
    "- `pnpm arch:check` — the full-tree scorecard. Always exits 0: a red scorecard is the",
    "  migration backlog, never a pass/fail answer.",
    "- `pnpm arch:explain <rule>` — one rule: severity, doc anchor, fix recipe, and a",
    "  fixture-derived good/bad example.",
    "- `pnpm arch:sync` — regenerate the generated architecture skill, prompt snippet and CLI",
    "  command blocks from their single sources.",
    "- `pnpm check:dead-code:gate` — V-10, the fourth strict instrument beside `V-6b`, `N-3`",
    "  and `N-4`: runs knip in production mode, classifies the public, test-only,",
    "  required-by-rule and internal classes, and fails on an unallowlisted internal dead export.",
    "- `pnpm verify:quick` — the fast loop: changed-file lint (`lint:changed`) plus `arch:check --changed`.",
    "  It is a fixed alias and forwards no arguments, so `--base` does not reach either half; supply",
    "  the base via `TRAILSTEP_CHANGED_BASE` or `GITHUB_BASE_REF`, or run `node scripts/changed-lane.ts",
    "  lint --base <ref>` and `pnpm arch:check --changed --base <ref>` directly (`arch:check --changed`",
    "  also resolves a git upstream/remote default branch). It fails closed without a base.",
    "  It is not a typecheck substitute.",
    "- `pnpm verify` — the full gate: lint, typecheck, `arch:check --check`, the V-10",
    "  `check:dead-code:gate` gate, package and lockfile checks, `test:fast`.",
    "",
    "Run `pnpm verify` before declaring done.",
    "",
    "## Trees",
    "",
    `Layers, low → high (project order): ${manifest.treeLayers.map((layer) => `\`${layer}\``).join(", ")}.`,
    "",
    ...manifest.trees.map((tree) => {
      const dispatchers = tree.dispatchers ?? [];
      const allowance =
        dispatchers.length === 0
          ? ""
          : `, dispatchers: ${dispatchers.map((dispatcher) => `\`${dispatcher}\``).join(", ")}`;
      return `- \`${tree.id}\` — \`${tree.root}\`, layer: \`${tree.layer}\`, gate: ${tree.gate}${allowance}.`;
    }),
    "",
    "`--report` and `--check` analyze every tree; `--changed` analyzes only the trees its touched",
    "files belong to. A tree's `gate` decides the verdict: `block` strict findings fail the",
    "command; `report` findings are printed and never fail. Gate never changes a rule's severity.",
    "",
    "## State contract",
    "",
    "- `--changed` blocks on touched files in a `gate: block` tree; `--check` blocks when a",
    "  `gate: block` tree is red; bare `arch:check`/`--report` only reports. `pnpm verify` composes",
    "  the blocking `--check`; `pnpm verify:quick` composes the blocking `--changed` scope.",
    "- Report-only rules never block; review-set rules have no checker at all.",
    "- Severity lives in the manifest, never in a flag: there is no `--skip <rule>`.",
    "- A diagnostic's `Fix:` line is the remediation; the rule anchor explains why.",
    "",
    "## Strict rules (they block in a `gate: block` tree)",
    "",
    ...ruleList(manifest),
    "",
    `Report-only (visible, never blocking): ${inlineRuleList(manifest, "report")}.`,
    `Review set (no checker): ${inlineRuleList(manifest, "review")}.`,
    `Budgets: folder width owner gate ${width.owner.gate} / band root gate ${width.bandRoot.gate} logical children (colocated tests never count);`,
    `file lines ${lines.limit} (${lines.rule}, ${lines.owner}-owned).`,
    "",
    ...projectArchitectureLines(guidance),
    "## Recovering from one diagnostic",
    "",
    "1. Apply the diagnostic's `Fix:` to the file it names — that recipe is the whole change.",
    "2. `pnpm arch:explain <rule>` when you need the anchor and a good/bad example.",
    "3. Iterate with `pnpm verify:quick`; run `pnpm verify` before declaring done.",
    `4. Normative source, single home: ${manifest.docUri} — read it; never restate it.`,
    "",
  ].join("\n");
}

/** Renders and writes the artifact, creating its directory. Returns the byte length. */
export function writeSkill(manifest: ArchRegistry, filePath: string): number {
  const text = renderSkill(manifest);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, text, "utf8");
  return Buffer.byteLength(text, "utf8");
}
