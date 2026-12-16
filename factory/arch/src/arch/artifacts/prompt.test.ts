import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ArchManifest, RuleSpec } from "../manifest.js";
import { manifest } from "../manifest.js";
import {
  PROMPT_ARTIFACT_PATH,
  promptArtifactPath,
  readCommittedPrompt,
  renderPrompt,
  writePrompt,
} from "./prompt.js";

/**
 * W2's drift guard.
 *
 * The snippet `create-flows` injects into its planner/reviewer/implementer
 * prompts is committed source, generated from this manifest. A manifest edit
 * that never reached the artifact would leave every delegate reading a stale
 * rule list, so the comparison is a byte equality and the mutation probe proves
 * it is not vacuous.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

const STRICT_RULE_IDS = manifest.ruleOrder.filter(
  (rule) => manifest.rules[rule].severity === "strict",
);

/** A manifest superset: the red phase without touching the real manifest. */
function withExtraStrictRule(rule: string, spec: RuleSpec): ArchManifest {
  return {
    ...manifest,
    rules: { ...manifest.rules, [rule]: spec },
    ruleOrder: [...manifest.ruleOrder, rule],
  } as unknown as ArchManifest;
}

describe("generated mechanical-rule prompt snippet", () => {
  it("is byte-identical to the committed create-flows artifact", () => {
    expect(renderPrompt(manifest)).toBe(readCommittedPrompt(REPO_ROOT));
  });

  it("represents a manifest change without regeneration as drift", () => {
    const mutated = renderPrompt(
      withExtraStrictRule("G9", {
        severity: "strict",
        anchor: "G9 | Drift probe",
        fix: "Fix the drift probe rule.",
      }),
    );

    expect(mutated).not.toBe(readCommittedPrompt(REPO_ROOT));
    expect(mutated).toContain("- `G9` — Fix the drift probe rule.");

    // Changing an existing fix recipe must change the snippet too.
    const changedFix = renderPrompt({
      ...manifest,
      rules: {
        ...manifest.rules,
        G1: { ...manifest.rules.G1, fix: "Mutated fix recipe." },
      },
    });
    expect(changedFix).not.toBe(readCommittedPrompt(REPO_ROOT));
    expect(changedFix).toContain("- `G1` — Mutated fix recipe.");
  });

  it("renders the required heading, commands, strict rules and budgets", () => {
    const text = renderPrompt(manifest);

    expect(text.startsWith("## Architecture gate (mechanical rules)\n")).toBe(true);
    expect(text.endsWith("\n")).toBe(true);
    for (const command of [
      "pnpm arch:check --changed",
      "pnpm arch:check --check",
      "pnpm arch:explain <rule>",
      "pnpm verify:quick",
      "pnpm verify",
    ]) {
      expect(text).toContain(command);
    }
    expect(STRICT_RULE_IDS.length).toBeGreaterThan(0);
    for (const rule of STRICT_RULE_IDS) {
      expect(text).toContain(`- \`${rule}\` — ${manifest.rules[rule].fix}`);
    }
    expect(text).toContain("Owner folder: 8 logical children");
    expect(text).toContain("Band root: 12 logical children");
    expect(text).toContain("File: 600 lines");
    expect(text).toContain("architecture/README.md");
    expect(text).toContain(manifest.docUri);
  });

  it("stays deterministic and within the 44-line budget", () => {
    const text = renderPrompt(manifest);

    expect(text).toBe(renderPrompt(manifest));
    const lineCount = text.split("\n").length - 1;
    // One bullet per strict rule plus 24 lines of fixed scaffolding. W8-B
    // promoted T-3, and D5 promoted N-5 while removing T-4, so the 20-rule
    // strict set now needs 44 lines; the cap stays a real ceiling rather than
    // an open-ended allowance.
    expect(lineCount).toBeGreaterThanOrEqual(25);
    expect(lineCount).toBeLessThanOrEqual(44);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(text).not.toContain(REPO_ROOT);
    expect(text).not.toContain("/home/");
  });

  it("is the only sanctioned copy, inside create-flows prompt source", () => {
    expect(PROMPT_ARTIFACT_PATH).toBe(
      "packages/create-flows/src/shared/architecture-context/architecture-rules.md",
    );
    expect(promptArtifactPath("/repo")).toBe(
      path.join(
        "/repo",
        "packages",
        "create-flows",
        "src",
        "shared",
        "architecture-context",
        "architecture-rules.md",
      ),
    );
  });

  it("writes the artifact and reports its byte length", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "arch-prompt-"));
    try {
      const target = path.join(directory, "nested", "architecture-rules.md");
      const bytes = writePrompt(manifest, target);
      expect(bytes).toBe(Buffer.byteLength(renderPrompt(manifest), "utf8"));
      expect(await readFile(target, "utf8")).toBe(renderPrompt(manifest));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
