import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import type { StepNode, StepPhase } from "../src/api/authoring.js";
import { done } from "../src/api/authoring.js";
import { walkStepPhases } from "../src/internal/execution/continuation/run-continuation/step/step-phases/step-phase-walk.js";

function collectProductionSources(root: string): readonly { relative: string; content: string }[] {
  const files: { relative: string; content: string }[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
        continue;
      }
      if (
        !entry.name.endsWith(".ts") ||
        entry.name.endsWith(".test.ts") ||
        entry.name.endsWith(".test-support.ts") ||
        entry.name.endsWith("-fixtures.ts")
      ) {
        continue;
      }
      files.push({
        relative: path.relative(root, fullPath).replaceAll("\\", "/"),
        content: readFileSync(fullPath, "utf8"),
      });
    }
  };
  visit(root);
  return files;
}

const WAIT_MATCHER_HOME = "continuation/run-continuation/wait/validation.ts";

/**
 * Any wait-definition matcher/resolver outside the single wait home would be a
 * second implementation of the "which wait phase does this id name" rule. The
 * check is name-independent: it flags comparisons of a wait definition's id
 * against a wait-id parameter, regardless of what the duplicate is called.
 */
function findDuplicateWaitMatchers(
  sources: readonly { readonly relative: string; readonly content: string }[],
): readonly string[] {
  const idComparison =
    /(?:\bwait\??\.id\b|\.[iI]d)\s*[!=]==?\s*[^;\n]*\b[wW]ait[Ii]d\b|\b[wW]ait[Ii]d\b\s*[!=]==?\s*[^;\n]*\.[iI]d\b/;
  return sources
    .filter((source) => source.relative !== WAIT_MATCHER_HOME)
    .filter((source) => idComparison.test(source.content))
    .map((source) => source.relative);
}

describe("step-phase walker single-home guard", () => {
  it("rejects duplicate static wait ids before any phase runs", async () => {
    const duplicateWait = {
      id: "approval",
      kind: "input",
      message: "Approve?",
      output: { approved: "boolean" },
    } as const;
    const phases: readonly StepPhase[] = [
      { kind: "wait", wait: duplicateWait },
      { kind: "wait", wait: duplicateWait },
      { kind: "do", onOutput: () => done({}) },
    ];
    const stepNode: StepNode = {
      kind: "step",
      config: { id: "guard-duplicate-step", input: {} },
      phases,
      onOutput: () => done({}),
    };

    const result = await walkStepPhases({
      stepNode,
      validateStaticWaitIds: true,
      onPrompt: async () => ({ kind: "continue", phaseValue: {} }),
      onDo: async () => ({ kind: "node", node: done({}) }),
      onMissingDo: async () => ({
        status: "failure",
        failure: { code: "missing_do", message: "missing do" },
      }),
    });

    expect(result).toEqual({
      status: "duplicate-wait",
      stepId: "guard-duplicate-step",
      waitId: "approval",
    });
  });

  it("keeps one phase loop, one waits proxy, one duplicate rule, and one wait matcher", () => {
    const executionRoot = path.resolve(import.meta.dirname, "../src/internal/execution");
    const sources = collectProductionSources(executionRoot);

    const waitsProxyDefinitions = sources
      .filter((source) => /\bfunction withWaitsDoContext\b/.test(source.content))
      .map((source) => source.relative);
    expect(waitsProxyDefinitions).toEqual([
      "continuation/run-continuation/step/step-phases/step-phase-walk.ts",
    ]);

    const waitRuleDefinitions = sources
      .filter(
        (source) =>
          /\bfunction claimWaitId\b/.test(source.content) ||
          /\bfunction findStaticDuplicateWaitId\b/.test(source.content) ||
          /\bfunction waitPhaseMatchesId\b/.test(source.content),
      )
      .map((source) => source.relative);
    expect(waitRuleDefinitions).toEqual([WAIT_MATCHER_HOME]);
    expect(findDuplicateWaitMatchers(sources)).toEqual([]);

    const phaseLoops = sources
      .filter(
        (source) =>
          source.content.includes("getStepPhases") &&
          /\bfor\s*\([^)]*\bof\s+(?:getStepPhases\([^)]*\)|phases(?:\s*\.entries\(\))?)/.test(
            source.content,
          ),
      )
      .map((source) => source.relative);
    expect(phaseLoops).toEqual([
      "continuation/run-continuation/step/step-phases/step-phase-walk.ts",
    ]);

    const consumers = [
      "continuation/run-continuation/step/step-phases/phases.ts",
      "resume/replay-completed-steps/replay-step-phases.ts",
      "resume/reattach-in-progress-step/reattach-in-progress-step.ts",
      "resume/replay-to-waiting-step/replay-waiting-step-prefix.ts",
    ];
    for (const consumer of consumers) {
      const source = sources.find((candidate) => candidate.relative === consumer);
      expect(source, `${consumer} must exist`).toBeDefined();
      expect(source?.content).toMatch(/walkStepPhases\s*(?:<[^>]*>\s*)?\(/);
    }
  });

  it("flags a renamed duplicate wait matcher outside the single home", () => {
    const seeded = [
      {
        relative: "resume/legacy-wait-matcher.ts",
        content:
          "export function legacyWaitMatches(phase: WaitPhase, waitId: string) { return phase.wait.id === waitId; }",
      },
      {
        relative: WAIT_MATCHER_HOME,
        content:
          "export async function waitPhaseMatchesId(phase: WaitPhase, waitId: string) { return (await resolveWaitDefinition(phase)).id === waitId; }",
      },
    ];
    expect(findDuplicateWaitMatchers(seeded)).toEqual(["resume/legacy-wait-matcher.ts"]);
    expect(findDuplicateWaitMatchers(seeded.slice(1))).toEqual([]);
  });
});
