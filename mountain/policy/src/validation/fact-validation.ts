/**
 * Fact and rule-home validation for `manifestProblems`.
 *
 * Split out of `manifest-tree-validation.ts` to keep both files under the
 * file-size budget (G6, owned by the configured external tool). Paths stay structural here (containment,
 * not filesystem existence): whether a declared writer is actually in the
 * analyzed tree is N-5's reportable finding.
 */

import type { FactDeclaration, RuleHomeEntry } from "../schema/schema.js";

interface FactProblem {
  readonly code: string;
  readonly message: string;
}

const RULE_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function isSafeRelativePath(value: string): boolean {
  return (
    value.trim() !== "" &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    !value.split("/").includes("..")
  );
}

/**
 * Validates the optional manifest-declared rule-home vocabulary: a list of
 * unique, non-empty kebab-case rule names. Absent means rule names are open.
 */
export function ruleHomeVocabularyProblems(
  vocabulary: readonly string[] | undefined,
): FactProblem[] {
  const problems: FactProblem[] = [];
  if (vocabulary === undefined) {
    return problems;
  }
  if (!Array.isArray(vocabulary)) {
    problems.push({
      code: "rule-home-vocabulary-invalid",
      message: "ruleHomeVocabulary must be an array of non-empty kebab-case rule names",
    });
    return problems;
  }
  const seen = new Set<string>();
  for (const entry of vocabulary) {
    const name = typeof entry === "string" ? entry : "";
    if (!RULE_NAME_PATTERN.test(name)) {
      problems.push({
        code: "rule-home-vocabulary-invalid",
        message: `ruleHomeVocabulary entry "${String(entry)}" must be non-empty kebab-case`,
      });
      continue;
    }
    if (seen.has(name)) {
      problems.push({
        code: "rule-home-vocabulary-duplicate",
        message: `ruleHomeVocabulary declares "${name}" more than once`,
      });
    }
    seen.add(name);
  }
  return problems;
}

/**
 * Facts declare one writer and readers inside the tree, and ruleHomes declare
 * the consumer's single owner per cross-cutting rule. A declared vocabulary
 * closes the rule-name set; without one, names are open validated strings.
 * Paths stay structural here (containment, not filesystem existence): whether a
 * declared writer is actually in the analyzed tree is N-5's reportable finding.
 */
export function treeFactProblems(
  facts: readonly FactDeclaration[] | undefined,
  ruleHomes: readonly RuleHomeEntry[] | undefined,
  ruleHomeVocabulary: readonly string[] | undefined,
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

  const vocabulary =
    ruleHomeVocabulary === undefined ? undefined : new Set<string>(ruleHomeVocabulary);
  const seenRuleHomes = new Set<string>();
  for (const home of ruleHomes ?? []) {
    const rawRule: unknown = (home as { readonly rule?: unknown }).rule;
    const ruleName = typeof rawRule === "string" ? rawRule : "";
    if (!RULE_NAME_PATTERN.test(ruleName)) {
      add(
        "rule-home-rule-invalid",
        `declares rule home for malformed rule name "${String(rawRule)}"`,
      );
    } else if (vocabulary !== undefined && !vocabulary.has(ruleName)) {
      add(
        "rule-home-rule-invalid",
        `declares rule home for unknown rule "${ruleName}" (not in ruleHomeVocabulary)`,
      );
    }
    const key = ruleName === "" ? String(rawRule) : ruleName;
    if (seenRuleHomes.has(key)) {
      add("rule-home-duplicate", `declares rule "${key}" more than once`);
    }
    seenRuleHomes.add(key);
    if (!isSafeRelativePath(home.home)) {
      add(
        "rule-home-path-invalid",
        `rule "${key}" home "${home.home}" must be a repo-relative path`,
      );
    }
    const rawSymbols: unknown = (home as { readonly symbols?: unknown }).symbols;
    if (rawSymbols !== undefined) {
      if (!Array.isArray(rawSymbols)) {
        add(
          "rule-home-symbols-invalid",
          `rule "${key}" symbols must be an array of non-empty identifier names`,
        );
      } else {
        const seenSymbols = new Set<string>();
        for (const symbol of rawSymbols) {
          if (typeof symbol !== "string" || !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(symbol)) {
            add(
              "rule-home-symbols-invalid",
              `rule "${key}" symbol "${String(symbol)}" must be a non-empty identifier name`,
            );
            continue;
          }
          if (seenSymbols.has(symbol)) {
            add(
              "rule-home-symbol-duplicate",
              `rule "${key}" declares symbol "${symbol}" more than once`,
            );
          }
          seenSymbols.add(symbol);
        }
      }
    }
    const rawAllowOutside: unknown = (home as { readonly allowOutsideTree?: unknown })
      .allowOutsideTree;
    if (rawAllowOutside !== undefined && typeof rawAllowOutside !== "boolean") {
      add(
        "rule-home-allow-outside-tree-invalid",
        `rule "${key}" allowOutsideTree must be a boolean`,
      );
    }
  }

  return problems;
}
