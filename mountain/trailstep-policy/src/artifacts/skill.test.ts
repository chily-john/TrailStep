import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ArchRegistry, RuleSpec } from "../manifest.js";
import { manifest } from "../manifest.js";
import {
  PROJECT_ARCHITECTURE_GUIDANCE,
  readCommittedSkill,
  renderSkill,
  SKILL_ARTIFACT_PATH,
  skillArtifactPath,
  writeSkill,
} from "./skill.js";

/**
 * Story 110's drift guard.
 *
 * The skill is generated from the manifest, so the only failure mode that
 * matters is a manifest edit that never reached the artifact: an agent would
 * then read a rule list that the checker no longer enforces. This test is the
 * byte comparison that makes that edit impossible to merge, plus the two
 * probes that prove the comparison is not vacuous (a manifest change must
 * change the rendered text) and that the artifact is where the harness looks.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

const STRICT_RULE_IDS = manifest.ruleOrder.filter(
  (rule) => manifest.rules[rule]?.severity === "strict",
);

const REPORT_RULE_IDS = manifest.ruleOrder.filter(
  (rule) => manifest.rules[rule]?.severity === "report",
);

const REVIEW_RULE_IDS = manifest.ruleOrder.filter(
  (rule) => manifest.rules[rule]?.severity === "review",
);

/** A manifest superset: the red phase without touching the real manifest. */
function withExtraStrictRule(rule: string, spec: RuleSpec): ArchRegistry {
  return {
    ...manifest,
    rules: { ...manifest.rules, [rule]: spec },
    ruleOrder: [...manifest.ruleOrder, rule],
  } as unknown as ArchRegistry;
}

describe("generated architecture skill", () => {
  it("is byte-identical to the committed artifact", () => {
    expect(
      renderSkill(manifest),
      `Generated architecture skill drifted; run \`pnpm arch:sync\` to update ${SKILL_ARTIFACT_PATH}.`,
    ).toBe(readCommittedSkill(REPO_ROOT));
  });

  it("represents a manifest change without regeneration as drift", () => {
    const mutated = renderSkill(
      withExtraStrictRule("G99", {
        severity: "strict",
        anchor: "G99 | Drift probe",
        fix: "Fix the drift probe rule.",
      }),
    );

    // The rendered text changed, so the committed artifact would no longer match.
    expect(mutated).not.toBe(readCommittedSkill(REPO_ROOT));
    expect(mutated).toContain("`G99`");
    // Re-severitying an existing rule must also be visible.
    const demoted = renderSkill(
      withExtraStrictRule("G1", {
        ...manifest.rules.G1,
        severity: "report",
      }),
    );
    expect(demoted).not.toContain("- `G1`");
  });

  it("is the only sanctioned copy, at the harness's project skill path", () => {
    expect(SKILL_ARTIFACT_PATH).toBe(".agents/skills/trailstep-architecture/SKILL.md");
    expect(skillArtifactPath("/repo")).toBe(
      path.join("/repo", ".agents", "skills", "trailstep-architecture", "SKILL.md"),
    );
  });

  it("carries the command and state contract, not rule prose", () => {
    const text = readCommittedSkill(REPO_ROOT);
    for (const contract of [
      "pnpm arch:check --changed",
      "pnpm arch:check --check",
      "pnpm arch:check",
      "pnpm arch:explain",
      "pnpm arch:sync",
      "pnpm check:dead-code:gate",
      "fourth strict instrument beside `V-6b`, `N-3`",
      "pnpm verify:quick",
      "the fast loop: changed-file lint (`lint:changed`) plus `arch:check --changed`",
      "It is a fixed alias and forwards no arguments",
      "`--base` does not reach either half",
      "TRAILSTEP_CHANGED_BASE",
      "GITHUB_BASE_REF",
      "node scripts/changed-lane.ts",
      "pnpm arch:check --changed --base <ref>",
      "pnpm verify",
      "Run `pnpm verify` before declaring done.",
      "It is not a typecheck substitute.",
      "`--changed` blocks on touched files in a `gate: block` tree; `--check` blocks when a",
      "there is no `--skip <rule>`",
      manifest.docUri,
      "## Trees",
      "Layers, low → high (project order): `checker-policy`, `checker`, `runtime`, `surfaces`, `transport`, `products`, `trailleap`, `mountain`, `policy`, `legacy`.",
      "- `core` — `engine/core`, layer: `runtime`, gate: block.",
      "- `arch` — `mountain/arch`, layer: `checker`, gate: block.",
      "`--report` and `--check` analyze every tree; `--changed` analyzes only the trees its touched",
      "files belong to. A tree's `gate` decides the verdict: `block` strict findings fail the",
    ]) {
      expect(text).toContain(contract);
    }
    expect(text.startsWith("---\nname: trailstep-architecture\n")).toBe(true);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("lists a tree's declared dispatchers next to its gate", () => {
    const dispatcher = "mountain/flows/src/feature-implementation/steps/story/story-router";
    const withDispatcher: ArchRegistry = {
      ...manifest,
      trees: manifest.trees.map((tree) =>
        tree.id === "flows" ? { ...tree, dispatchers: [dispatcher] } : tree,
      ),
    };

    expect(renderSkill(withDispatcher)).toContain(
      `- \`flows\` — \`mountain/flows\`, layer: \`mountain\`, gate: block, dispatchers: \`${dispatcher}\`.`,
    );
  });

  it("carries no normative-doc prose, only the pointer to it", () => {
    // The artifact may cite the normative doc's URI, never restate its prose.
    // These are distinctive sentences from
    // `viking://resources/trailstep/docs/architecture/codebase-architecture.md`
    // (§1 change invariant, §1.1 why this repo, §2 graph-is-truth); a copy-paste
    // of doc paragraphs into the generator would smuggle exactly this text in.
    const text = readCommittedSkill(REPO_ROOT);
    for (const prose of [
      "the cost of the next change",
      "Ambiguity is expensive",
      "The import graph is the evidence",
    ]) {
      expect(text).not.toContain(prose);
    }
  });

  it("lists every strict rule ID with its manifest fix recipe verbatim", () => {
    const text = readCommittedSkill(REPO_ROOT);
    expect(STRICT_RULE_IDS.length).toBeGreaterThan(0);
    for (const rule of STRICT_RULE_IDS) {
      expect(text).toContain(`- \`${rule}\` — ${manifest.rules[rule]?.fix ?? rule}`);
    }
    for (const rule of REPORT_RULE_IDS) {
      expect(text).toContain(`\`${rule}\``);
    }
    for (const rule of REVIEW_RULE_IDS) {
      expect(text).toContain(`\`${rule}\``);
    }
    // No strict rule may appear as a report/review entry.
    for (const rule of STRICT_RULE_IDS) {
      expect(text).not.toContain(`Report-only (visible, never blocking): ${rule}`);
    }
  });

  /** The authority section, from its heading up to the recovery loop. */
  function authoritySection(text: string): string {
    const start = text.indexOf("## Rule authority and this project");
    const end = text.indexOf("## Recovering from one diagnostic");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return text.slice(start, end);
  }

  it("routes to the project architecture entry point only once the project publishes it", () => {
    const text = readCommittedSkill(REPO_ROOT);
    const section = authoritySection(text);
    // Rendered after the rule table and before the recovery loop: the reader
    // meets the method first, then its application here.
    expect(text.indexOf("## Rule authority and this project")).toBeGreaterThan(
      text.indexOf("## Strict rules (they block in a `gate: block` tree)"),
    );

    const entryPointBullets = section
      .split("\n- ")
      .map((bullet) => bullet.replace(/\s+/g, " ").trim())
      .filter((bullet) => bullet.includes("is the entry point"));

    if (existsSync(path.join(REPO_ROOT, ".mountain", "README.md"))) {
      // The directory has landed: the section must name its README as the entry point.
      expect(section.replace(/\s+/g, " ")).toContain("`.mountain/README.md` is the entry point");
      return;
    }

    // No `.mountain/` directory yet: one conditional bullet that names the
    // path, so it is ready to become unconditional when the project publishes it.
    expect(entryPointBullets).toHaveLength(1);
    expect(
      entryPointBullets[0]?.startsWith(
        "When the project publishes an `.mountain/` directory, `.mountain/README.md` is the entry point",
      ),
    ).toBe(true);
  });

  it("states the universal-rules-win precedence unconditionally", () => {
    const section = authoritySection(readCommittedSkill(REPO_ROOT)).replace(/\s+/g, " ");
    expect(section).toContain("If the two appear to conflict, the universal rule wins");
    expect(section).toContain("raise the conflict as a finding");
    expect(section).toContain("not as licence to follow the project's version.");
    expect(section).toContain("Amending a rule is its own process.");
    expect(section).toContain("not a competing methodology, and it never relaxes a strict rule.");
  });

  it("derives the rules from the normative source instead of competing with it", () => {
    const section = authoritySection(readCommittedSkill(REPO_ROOT)).replace(/\s+/g, " ");
    expect(section).toContain("are the universal architecture methodology every agent must apply");
    expect(section).toContain(
      "Their normative source remains the single home named in the recovery loop below.",
    );
    expect(section).not.toContain("definitive method");
    expect(section).not.toContain("The strict subset is exactly what the gate enforces");
  });

  it("renders the project-architecture guidance instead of baking it into the artifact", () => {
    const committed = renderSkill(manifest);

    const rerouted = renderSkill(manifest, {
      ...PROJECT_ARCHITECTURE_GUIDANCE,
      entryPoint: ".mountain/OTHER.md",
    });
    expect(rerouted).not.toBe(committed);
    expect(rerouted.replace(/\s+/g, " ")).toContain("`.mountain/OTHER.md` is the entry point");
    expect(rerouted.replace(/\s+/g, " ")).not.toContain("`.mountain/README.md` is the entry point");

    const reweighted = renderSkill(manifest, {
      ...PROJECT_ARCHITECTURE_GUIDANCE,
      precedence: "the probe's text wins.",
    });
    expect(reweighted).not.toBe(committed);
    expect(reweighted).toContain("If the two appear to conflict, the probe's text wins.");
  });

  it("writes the same bytes the renderer returns", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "trailstep-skill-"));
    try {
      const target = path.join(directory, "nested", "SKILL.md");
      const bytes = writeSkill(manifest, target);
      expect(bytes).toBe(Buffer.byteLength(renderSkill(manifest), "utf8"));
      expect(await readFile(target, "utf8")).toBe(renderSkill(manifest));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
