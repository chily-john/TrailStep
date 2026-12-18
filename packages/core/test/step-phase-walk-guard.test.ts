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

const WAIT_HOME_DIR = "continuation/run-continuation/wait/";
const WAIT_MATCHER_HOME = `${WAIT_HOME_DIR}validation.ts`;

/**
 * Any wait-definition matcher/resolver outside the wait home would be a second
 * implementation of the "which wait phase does this id name" rule. The check
 * is name-independent: it flags wait-id comparisons regardless of parameter or
 * local names, destructured wait-id aliases, and duplicate wait-definition
 * resolver logic that does not share the canonical function name.
 */
function findDuplicateWaitMatchers(
  sources: readonly { readonly relative: string; readonly content: string }[],
): readonly string[] {
  return sources
    .filter((source) => !source.relative.startsWith(WAIT_HOME_DIR))
    .filter((source) => containsDuplicateWaitLogic(source.content))
    .map((source) => source.relative);
}

function containsDuplicateWaitLogic(content: string): boolean {
  // A wait definition id compared against any variable name (renamed params,
  // locals such as `resolvedWait.id === expected`, or destructured ids).
  const waitIdComparison =
    /(?:\.\s*wait\b[^;\n]*?\.\s*id\b|\b[\w$]*[Ww]ait[\w$]*\s*\??\.\s*id\b|\bwait\s*\??\.\s*id\b)\s*[!=]==?|[!=]==?\s*(?:\.\s*wait\b[^;\n]*?\.\s*id\b|\b[\w$]*[Ww]ait[\w$]*\s*\??\.\s*id\b|\bwait\s*\??\.\s*id\b)/;
  if (waitIdComparison.test(content)) {
    return true;
  }
  if (destructuredWaitIdCompared(content)) {
    return true;
  }
  // A second resolver implementation: checking whether a phase wait is a
  // function, invoking it, or returning it, without using the wait home.
  const duplicateResolver =
    /typeof\s+[\w$.?]+\s*\.\s*wait\s*[!=]==?\s*["']function["']|\.\s*wait\s*\(|return\s+[\w$.?]+\s*\.\s*wait\b/;
  return duplicateResolver.test(content);
}

function destructuredWaitIdCompared(content: string): boolean {
  const destructure = /\{([^}\n]*)\}\s*=\s*(?:await\s+)?[^;\n]*(?:\bwait\b|\.wait\b)/gi;
  for (const match of content.matchAll(destructure)) {
    const fields = match[1] ?? "";
    const aliasMatch = fields.match(/\bid\b(?:\s*:\s*([A-Za-z_$][\w$]*))?/);
    if (aliasMatch === null) {
      continue;
    }
    const alias = aliasMatch[1] ?? "id";
    const aliasComparison = new RegExp(`\\b${alias}\\b\\s*[!=]==?|[!=]==?\\s*\\b${alias}\\b`);
    if (aliasComparison.test(content)) {
      return true;
    }
  }
  return false;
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

  it("flags renamed, destructured, and resolver-duplicate wait logic outside the single home", () => {
    const home = {
      relative: WAIT_MATCHER_HOME,
      content:
        "export async function waitPhaseMatchesId(phase: WaitPhase, waitId: string) { return (await resolveWaitDefinition(phase)).id === waitId; }",
    };
    const seeded = [
      {
        relative: "resume/renamed-param-matcher.ts",
        content:
          "export function legacyWaitMatches(phase: WaitPhase, expected: string) { return phase.wait.id === expected; }",
      },
      {
        relative: "resume/renamed-local-matcher.ts",
        content:
          "export function legacyLocalMatches(phase: WaitPhase, id: string) { const resolvedWait = phase.wait; return resolvedWait.id === id; }",
      },
      {
        relative: "resume/destructured-matcher.ts",
        content:
          "export function legacyDestructuredMatches(phase: WaitPhase, expected: string) { const { id: waitIdValue } = phase.wait; return waitIdValue === expected; }",
      },
      {
        relative: "resume/duplicate-resolver.ts",
        content:
          "export function legacyResolve(phase: WaitPhase, ctx: unknown) { if (typeof phase.wait !== 'function') return phase.wait; return phase.wait(ctx); }",
      },
      home,
    ];
    expect(findDuplicateWaitMatchers(seeded)).toEqual([
      "resume/renamed-param-matcher.ts",
      "resume/renamed-local-matcher.ts",
      "resume/destructured-matcher.ts",
      "resume/duplicate-resolver.ts",
    ]);
    expect(findDuplicateWaitMatchers([home])).toEqual([]);
  });
});
