/**
 * Charter P3-D fact and rule-home validation for `manifestProblems`.
 *
 * Split out of `manifest-tree-validation.ts` to keep both files under the
 * 600-line budget (G6, Biome-owned). Paths stay structural here (containment,
 * not filesystem existence): whether a declared writer is actually in the
 * analyzed tree is N-5's reportable finding.
 */

import type { FactDeclaration, RuleHomeEntry } from "../manifest.js";
import { RULE_HOMES } from "../trees/trees.js";

interface FactProblem {
  readonly code: string;
  readonly message: string;
}

const RULE_HOME_VOCABULARY: ReadonlySet<string> = new Set(RULE_HOMES);

function isSafeRelativePath(value: string): boolean {
  return (
    value.trim() !== "" &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    !value.split("/").includes("..")
  );
}

/**
 * Charter P3-D: facts declare one writer and readers inside the tree, and
 * ruleHomes declare the closed vocabulary's single owner per rule. Paths stay
 * structural here (containment, not filesystem existence): whether a declared
 * writer is actually in the analyzed tree is N-5's reportable finding.
 */
export function treeFactProblems(
  facts: readonly FactDeclaration[] | undefined,
  ruleHomes: readonly RuleHomeEntry[] | undefined,
  treeId: string,
  treeRoot: string,
): FactProblem[] {
  const problems: FactProblem[] = [];
  const add = (code: string, message: string): void => {
    problems.push({ code, message: `tree "${treeId}" ${message}` });
  };

  const seenNames = new Set<string>();
  for (const fact of facts ?? []) {
    const name = fact.name.trim();
    if (name === "") {
      add("fact-name-missing", "declares a fact with no name");
    } else if (seenNames.has(name)) {
      add("fact-name-duplicate", `declares fact "${name}" more than once`);
    }
    seenNames.add(name);

    const artifact = fact.artifact.trim();
    const lastSegment = artifact.split("/").at(-1) ?? "";
    if (
      artifact === "" ||
      !isSafeRelativePath(artifact) ||
      artifact.endsWith("/") ||
      /^<[^>]+>$/u.test(lastSegment)
    ) {
      add(
        "fact-artifact-directory",
        `fact "${fact.name}" must name a file artifact, not a directory ("${fact.artifact}"); split it into per-file facts`,
      );
    }

    for (const [role, paths] of [
      ["writer", fact.writers],
      ["reader", fact.readers],
    ] as const) {
      for (const declaredPath of paths) {
        if (!isSafeRelativePath(declaredPath)) {
          add(
            `fact-${role}-path-invalid`,
            `fact "${fact.name}" has an invalid ${role} path "${declaredPath}"`,
          );
        } else if (!declaredPath.startsWith(`${treeRoot}/`)) {
          add(
            `fact-${role}-outside-tree`,
            `fact "${fact.name}" ${role} "${declaredPath}" is not inside tree root "${treeRoot}"`,
          );
        }
      }
    }
  }

  const seenRuleHomes = new Set<string>();
  for (const home of ruleHomes ?? []) {
    if (!RULE_HOME_VOCABULARY.has(home.rule)) {
      add("rule-home-rule-invalid", `declares rule home for unknown rule "${String(home.rule)}"`);
    }
    if (seenRuleHomes.has(home.rule)) {
      add("rule-home-duplicate", `declares rule "${home.rule}" more than once`);
    }
    seenRuleHomes.add(home.rule);
    if (!isSafeRelativePath(home.home)) {
      add(
        "rule-home-path-invalid",
        `rule "${home.rule}" home "${home.home}" must be a repo-relative path`,
      );
    }
  }

  return problems;
}
