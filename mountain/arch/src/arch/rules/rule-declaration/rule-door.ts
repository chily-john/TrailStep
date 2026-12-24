import path from "node:path";
import type { ArchManifest } from "@mountain/policy";
import type { ArchGraph } from "../../engine/engine.js";
import {
  buildRuleIndex,
  createDiagnostic,
  type Diagnostic,
  frontDoorBasename,
  isFixturePath,
  type RuleContext,
  type RuleIndex,
  typeDoorFamily,
} from "../kernel/kernel.js";
import { analyzeDoorExports } from "./door-chain/door-chain.js";

/**
 * V-6b: a folder's front door must own at least one exported symbol. "Owned"
 * means the symbol's *declaration* lives in a file under the door's own folder
 * (the door itself counts). A door that only re-exports from outside its folder
 * is a barrel or a placeholder: it exists to satisfy V-6, not to be a decision
 * surface (placement-doctrine amendment §3.2).
 *
 * PA3 tightening: re-export specifiers are followed transitively to the
 * declaring module, so a door that re-exports a sibling which itself re-exports
 * outside the folder is a barrel. The walk is cycle-guarded and capped at 16
 * hops; a chain that cannot be resolved is a diagnostic, never a pass.
 *
 * Strict since PD1, when the report-only backlog measured 0 violations. The
 * three declared exceptions live here as code, never as path pins: any door
 * under `api/` (the S-3 seam is intentionally pure re-exports), a package's
 * `src/index.ts` (the package root is outside V-6's folder loop), and a
 * declared `<folder>.types.ts` family. Nothing else is exempt; widening this
 * list needs a rule note.
 *
 * Source text arrives through the injected `RuleContext`, so the fixture
 * harness supplies the tree in memory and the real run reads from disk. Module
 * specifiers resolve through the graph's edges, so `.js` → `.ts` mapping, path
 * aliases, and workspace packages are the engine's decision, not this rule's.
 */
/** One folder whose front door V-6b analyzes, plus that door's file path. */
export interface DoorCandidate {
  readonly folder: string;
  readonly door: string;
}

/**
 * The doors V-6b analyzes: a folder below the package root, outside the `api/`
 * re-export seam and the declared type-only families, with at least one
 * production file and a production front door. A folder without a door is
 * V-6's finding, not a second report from this rule, so it never appears here.
 *
 * The rule and the placement counters both read this list, so the reported
 * door count cannot drift from what the rule actually checked.
 */
export function doorCandidates(index: RuleIndex): readonly DoorCandidate[] {
  const conventions = index.manifest.conventions;
  const candidates: DoorCandidate[] = [];
  for (const folder of index.folders) {
    if (folder === index.packageRoot || isFixturePath(index, folder)) {
      continue;
    }
    // A door under `api/` is the sanctioned pure re-export seam (S-3).
    if (folder.split("/").includes(conventions.publicSurfaceFolder)) {
      continue;
    }
    // A declared type-only family's door is its type surface, not a decision
    // surface; the family declaration is the existing, reviewed exemption.
    if (typeDoorFamily(index, folder) !== null) {
      continue;
    }
    const files = productionDirectFiles(index, folder);
    if (files.length === 0) {
      continue;
    }
    const door = path.posix.join(folder, frontDoorBasename(index, folder));
    if (!files.includes(door)) {
      continue;
    }
    candidates.push({ folder, door });
  }
  return candidates;
}

export function v6bDoorOwnsExports(
  graph: ArchGraph,
  manifest: ArchManifest,
  context: RuleContext,
): Diagnostic[] {
  const index = buildRuleIndex(graph, manifest);
  const edges = moduleEdges(graph);
  const diagnostics: Diagnostic[] = [];

  for (const { folder, door } of doorCandidates(index)) {
    const sourceText = context.readSource(door);
    if (sourceText === undefined) {
      continue;
    }

    const facts = analyzeDoorExports(door, folder, sourceText, edges, context);
    if (facts.owned) {
      continue;
    }

    const ownerName = path.posix.basename(folder);
    const doorName = path.posix.basename(door);
    const position = { file: door, line: facts.firstExportLine ?? 1, column: 1 };
    diagnostics.push(
      facts.exportCount === 0
        ? createDiagnostic(manifest, "V-6b", {
            ...position,
            target: folder,
            message: `door-exports-nothing: ${ownerName}/${doorName} exports no symbol; declare the folder's public surface in the door or delete it.`,
          })
        : facts.unresolved
          ? createDiagnostic(manifest, "V-6b", {
              ...position,
              target: folder,
              message: `door-export-chain-unresolved: ${ownerName}/${doorName} has an export chain that cannot be resolved${facts.firstProblem === null ? "" : ` (${facts.firstProblem})`}; declare the symbol in the door or fix the specifier.`,
            })
          : createDiagnostic(manifest, "V-6b", {
              ...position,
              target: folder,
              message: `door-reexports-only: every export of ${ownerName}/${doorName} resolves outside ${ownerName}/; declare an owned symbol in the door or delete the placeholder.`,
            }),
    );
  }

  return diagnostics;
}

/** A folder's direct production files, the same input V-6 uses. */
function productionDirectFiles(index: RuleIndex, folder: string): readonly string[] {
  return (index.children.get(folder)?.files ?? []).filter(
    (file) =>
      !file.endsWith(index.manifest.conventions.testSuffix) && index.typescriptPathSet.has(file),
  );
}

/**
 * The target each specifier resolves to, per importing file. The engine already
 * merged value and type edges and resolved `.js`/alias/package specifiers, so
 * the rule never re-implements resolution.
 */
function moduleEdges(graph: ArchGraph): ReadonlyMap<string, ReadonlyMap<string, string>> {
  const edges = new Map<string, Map<string, string>>();
  for (const edge of graph.edges) {
    let bySpecifier = edges.get(edge.from);
    if (bySpecifier === undefined) {
      bySpecifier = new Map();
      edges.set(edge.from, bySpecifier);
    }
    if (!bySpecifier.has(edge.specifier)) {
      bySpecifier.set(edge.specifier, edge.to);
    }
  }
  return edges;
}
