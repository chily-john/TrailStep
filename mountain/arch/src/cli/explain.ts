/**
 * `arch:explain` rendering (Story 106).
 *
 * The CLI embeds no rule prose: the summary is the manifest's anchor + fix
 * recipe (+ optional owner/notes), and legal targets are manifest data
 * (layer order, budgets, conventions, declared families). The good/bad
 * example is derived from the rule's Story 105 fixtures by the entrypoint and
 * passed in here, so this module stays a pure renderer.
 */

import type { ArchManifest, ArchRegistry, ArchTree, RuleId } from "@mountain/policy";
import { treeManifest } from "@mountain/policy";
import {
  bandRootsOf,
  type Diagnostic,
  isPerTreeRuleId,
  isRepoLevelRuleId,
  type RuleRegistry,
  renderDiagnostic,
} from "../arch/arch.js";

export interface ExplainExample {
  readonly passFiles: readonly string[];
  readonly failFiles: readonly string[];
  /** Every diagnostic the fail fixture produces; G5's two classes yield two. */
  readonly diagnostics: readonly Diagnostic[];
}

export function isKnownRule(manifest: ArchManifest, rule: string): rule is RuleId {
  return Object.hasOwn(manifest.rules, rule);
}

export function knownRuleIds(manifest: ArchManifest): readonly RuleId[] {
  return manifest.ruleOrder;
}

function treePolicyBlocks(
  registry: ArchRegistry,
  render: (policy: ArchManifest, tree: ArchTree) => readonly string[],
): string[] {
  if (registry.trees.length === 0) {
    return [];
  }
  return [
    "  Per-tree policy:",
    ...registry.trees.flatMap((tree) => {
      const lines = render(treeManifest(registry, tree), tree);
      return [`    ${tree.id}:`, ...lines.map((line) => `      ${line}`)];
    }),
  ];
}

function rankScopeLines(policy: ArchManifest): string[] {
  const layers = policy.ranks.flatMap((rank) => rank.docGroups);
  const unranked = policy.unrankedGroups.map(
    (group) =>
      `${group.name} (${group.root}; allowed import ranks: ${group.allowedImportRanks.length === 0 ? "none" : group.allowedImportRanks.join(", ")})`,
  );
  const unrankedLine = unranked.length === 0 ? [] : [`Unranked groups: ${unranked.join(", ")}`];
  if (layers.length === 0) {
    return [
      `No ranked groups declared; unranked groups: ${unranked.length === 0 ? "none" : unranked.join(", ")}`,
    ];
  }
  const ranks = policy.ranks.map((rank) => `rank ${rank.rank}: ${rank.docGroups.join(" → ")}`);
  const peers = policy.ranks.flatMap((rank) =>
    rank.forbiddenPeers.map((pair) => `${pair.from} ↮ ${pair.to}`),
  );
  return [
    `Layer order (first is lowest; imports point toward it): ${layers.join(", ")}`,
    ...ranks,
    `Forbidden same-rank pairs: ${peers.length === 0 ? "none" : peers.join(", ")}`,
    ...unrankedLine,
  ];
}

function declaredFamiliesLine(policy: ArchManifest): string {
  const families = [...policy.typeOnlyFamilies, ...policy.contractFamilyRoots];
  return `Declared type-only families: ${families.length === 0 ? "none" : families.join(", ")}`;
}

function conceptRosterLines(policy: ArchManifest): string[] {
  const roster = policy.concepts;
  const unowned = roster.filter((entry) => entry.status === "unowned").length;
  const moving = roster.filter((entry) => entry.status === "needs-move").length;
  const distinct = roster.flatMap((entry) => entry.distinctFrom ?? []);
  return [
    `Concept roster: ${roster.length} concept(s) in this tree (${unowned} unowned, ${moving} needs-move)`,
    ...roster.map(
      (entry) =>
        `  ${entry.concept}: ${entry.status} — ${entry.ownerPath ?? "no owner module"}${entry.targetPath === undefined ? "" : ` -> ${entry.targetPath}`}`,
    ),
    ...distinct.map((pair) => `  declared distinct: ${pair.types.join(" / ")} — ${pair.reason}`),
    `Overlap: shared member names / the larger type, report at >= ${policy.conventions.conceptOverlap.threshold.toFixed(2)} with at least ${policy.conventions.conceptOverlap.minimumMembers} members per type (same-module variants are not compared)`,
  ];
}

function lexiconLines(policy: ArchManifest): string[] {
  const lexicon = policy.folderLexicon;
  if (lexicon === undefined) {
    return ["N-4 is inert for this tree (no folder lexicon declared)"];
  }
  const conceptTerms = lexicon.terms.filter((entry) => entry.concept !== null);
  const capabilities = lexicon.terms.flatMap((entry) =>
    entry.concept === null ? entry.names : [],
  );
  const names = lexicon.terms.flatMap((entry) => entry.names);
  const mechanisms = [...policy.conventions.bannedFolderNames, ...lexicon.extraMechanismNames];
  return [
    `Lexicon: ${names.length} folder name(s) — ${conceptTerms.length} concept term(s), ${capabilities.length} capability noun(s); reviewed ${lexicon.reviewedOn}`,
    ...conceptTerms.map((entry) => `  ${entry.concept}: ${entry.names.join(", ")}`),
    `  capabilities: ${capabilities.join(", ")}`,
    `Scope: every folder under ${policy.conventions.internalFolder}/ in this tree`,
    `Mechanism words: ${mechanisms.join(", ")}`,
    `Per-folder declarations: ${lexicon.declarations.length === 0 ? "none" : lexicon.declarations.map((entry) => `${entry.path} (expires ${entry.expires})`).join(", ")}`,
  ];
}

function legalTargets(manifest: ArchRegistry, ruleId: RuleId): string[] {
  switch (ruleId) {
    case "G1":
    case "G2": {
      const shared = [
        "Layer order is each tree's own flattened docGroups; an import must point to an earlier group",
        "Forbidden same-rank pairs close a rank's band in both directions",
        ...(ruleId === "G1"
          ? [
              "Cycle scope: top-level group SCCs plus owner-folder SCCs computed per group",
              "A cross-group cycle is a group SCC only; it is never repeated as an owner-folder cycle",
              "Edge kinds that count: value and type-only; test files are excluded",
            ]
          : []),
      ];
      return [...shared, ...treePolicyBlocks(manifest, (policy) => rankScopeLines(policy))];
    }
    case "G4":
      return [
        "Scope: the owner's parent is a group root or a folder below one; top-level groups are never G4 cases",
        "Qualifying importer: a non-front-door import into the owner folder from outside it",
        `Value front door: <owner>/<owner>.ts`,
        `Type-only front door: <owner>/<owner>${manifest.conventions.typeOnlySuffix}`,
        "No rank-0 exemption inside a group; an intra-owner import or a front-door import is composition, not a reach-in",
        ...treePolicyBlocks(manifest, (policy) => [declaredFamiliesLine(policy)]),
      ];
    case "G5": {
      const ownerGate = manifest.budgets.folderWidth.owner.gate;
      const bandRootGate = manifest.budgets.folderWidth.bandRoot.gate;
      return [
        `Logical child: a production file or subfolder; colocated <stem>${manifest.conventions.testSuffix} files never add a child`,
        "Tests are reported as a separate scorecard count; fixture subtrees are excluded",
        `Owner folder: gate ${ownerGate} logical children (fixture: ${ownerGate} passes, ${ownerGate + 1} fails)`,
        `Band root: gate ${bandRootGate} logical children (fixture: ${bandRootGate} passes, ${bandRootGate + 1} fails)`,
        ...treePolicyBlocks(manifest, (policy) => [
          `Band roots (declared group roots): ${[...bandRootsOf(policy)].sort().join(", ") || "none"}`,
        ]),
      ];
    }
    case "G6":
      return [
        `File lines: ${manifest.budgets.fileLines.limit} (owner: ${manifest.budgets.fileLines.owner}, ${manifest.budgets.fileLines.rule})`,
      ];
    case "G8":
    case "V-6": {
      return [
        `Value front door: <owner>/<owner>.ts`,
        `Type-only front door: <owner>/<owner>${manifest.conventions.typeOnlySuffix}`,
        `Public surface folder (not an owner folder): ${manifest.conventions.publicSurfaceFolder}`,
        ...treePolicyBlocks(manifest, (policy) => [declaredFamiliesLine(policy)]),
      ];
    }
    case "V-6b": {
      return [
        "Owned export: a symbol whose declaration lives in the door or in a file under the door's own folder, following re-export specifiers transitively (max 16 hops)",
        "A chain that cannot be resolved, or that cycles, is reported as door-export-chain-unresolved; it is never treated as owned",
        `Value front door: <owner>/<owner>.ts`,
        `Exempt doors: any door under ${manifest.conventions.publicSurfaceFolder}/ (the S-3 re-export seam), the package's src/index.ts, and declared <owner>${manifest.conventions.typeOnlySuffix} families`,
        "Strict: a barrel door blocks its tree, and `--changed` blocks when the touched door is the barrel",
      ];
    }
    case "S-5":
      return [`Banned folder names: ${manifest.conventions.bannedFolderNames.join(", ")}`];
    case "S-6":
      return [
        `Internal folder: ${manifest.conventions.internalFolder}`,
        `Public surface folder: ${manifest.conventions.publicSurfaceFolder}`,
      ];
    case "V-4":
      return [
        `Repeated-prefix threshold: ${manifest.conventions.repeatedPrefixThreshold} files in one folder`,
      ];
    case "N-1":
      return [
        `Reserved basenames below the package root: ${manifest.conventions.reservedFilenames.join(", ")}`,
      ];
    case "N-3": {
      return [
        ...treePolicyBlocks(manifest, (policy) => conceptRosterLines(policy)),
        "A declared distinction silences one measured pair and is reported stale once either type is gone or the pair stops overlapping",
        "Inline restatement is not checked: it needs a type checker, and a property-name match would be a word match",
        "Strict: a duplicate shape blocks its tree, and `--changed` blocks when the touched file is the second declaration",
      ];
    }
    case "N-4": {
      const lexiconTrees = manifest.trees
        .filter((tree) => tree.folderLexicon !== undefined)
        .map((tree) => tree.id);
      return [
        `Lexicon scope: trees declaring a folder lexicon (${lexiconTrees.length === 0 ? "none" : lexiconTrees.join(", ")}); N-4 is inert for the others`,
        ...treePolicyBlocks(manifest, (policy) => lexiconLines(policy)),
        "Passes when the basename is a lexicon term, a direct child folder is a lexicon term (a band/group name), or a declaration licenses it",
        "A mechanism word is silenced only by a declaration that carries a finding id; an expired declaration stops licensing",
        "Hint: a case/prefix/substring match names a candidate; it is a hint, not a decision",
        "Strict: an unlicensed folder blocks its tree, and `--changed` blocks when a touched file's own folder is the unlicensed one",
      ];
    }
    case "M-6":
      return [`Scope: ${manifest.conventions.internalFolder}/`];
    case "T-1":
    case "T-2":
      return [
        `Test suffix: ${manifest.conventions.testSuffix}`,
        `Cross-cutting test folder: ${manifest.conventions.crossCuttingTestFolder}/`,
      ];
    case "G9": {
      const layers = manifest.treeLayers;
      return [
        `Layers, low → high (project order): ${layers.join(", ")}`,
        "A package dependency is legal only when the importer's layer index is strictly greater than the dependency's.",
        "Edges: production dependencies/peerDependencies plus production source imports; dev-only edges never constrain layering.",
        "Deep package subpaths are always violations; a published package.json export is not a source-import licence.",
        "Undeclared: a production import (value or type) needs dependencies/peerDependencies; a test file may use devDependencies.",
        "Runs once per invocation over every tree package; never attributed to one tree.",
      ];
    }
    case "G3":
      return [`Severity: ${manifest.rules[ruleId]?.severity ?? "unknown"} (no violation list)`];
    default:
      return ["No rule-specific target list in the manifest; the doc anchor defines it."];
  }
}

function fileLines(files: readonly string[]): string[] {
  const shown = files.slice(0, 8);
  const lines = shown.map((file) => `    - ${file}`);
  if (files.length > shown.length) {
    lines.push(`    … +${files.length - shown.length} more`);
  }
  return lines;
}

export function renderExplain(
  manifest: ArchRegistry,
  ruleId: RuleId,
  example: ExplainExample | null,
  ruleRegistry?: RuleRegistry,
): string {
  const spec = manifest.rules[ruleId];
  if (spec === undefined) {
    return `${ruleId} — unknown rule\n`;
  }
  const lines = [
    `${ruleId} — ${spec.anchor}`,
    `Severity: ${spec.severity}`,
    `Doc: ${manifest.docUri}#${spec.anchor}`,
    `Fix: ${spec.fix}`,
  ];
  if (spec.owner !== undefined) {
    lines.push(`Owner: ${spec.owner}`);
  }
  if (spec.notes !== undefined) {
    lines.push(`Notes: ${spec.notes}`);
  }
  lines.push("Legal targets:", ...legalTargets(manifest, ruleId).map((line) => `  ${line}`));
  lines.push("Example:");

  const implemented =
    ruleRegistry === undefined
      ? isPerTreeRuleId(ruleId) || isRepoLevelRuleId(ruleId)
      : isPerTreeRuleId(ruleId, ruleRegistry) || isRepoLevelRuleId(ruleId, ruleRegistry);
  if (!implemented || example === null) {
    lines.push(
      "  none — this rule has no checker implementation (report metric, external-tool-owned, or review-only).",
    );
    return `${lines.join("\n")}\n`;
  }

  lines.push(`  Good (fixture tree, no ${ruleId} diagnostic):`, ...fileLines(example.passFiles));
  lines.push(`  Bad (fixture tree, ${ruleId} diagnostic):`);
  if (example.diagnostics.length === 0) {
    lines.push(`    the fail fixture produced no ${ruleId} diagnostic (fixture drift).`);
  } else {
    for (const diagnostic of example.diagnostics) {
      lines.push(
        ...renderDiagnostic(diagnostic)
          .split("\n")
          .map((line) => `    ${line}`),
      );
    }
    lines.push("    Fixture files:", ...fileLines(example.failFiles));
  }
  return `${lines.join("\n")}\n`;
}
