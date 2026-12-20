import path from "node:path";
import type { ArchManifest } from "@mountains/policy";
import {
  type ArchGraph,
  buildRuleIndex,
  type Diagnostic,
  isG4ReachIn,
  isG4ScopeFolder,
  type RuleIndex,
  stronglyConnectedComponents,
} from "../../arch/arch.js";

/**
 * How a rule's diagnostic maps onto the changed-files scope. This table is the
 * normative ratchet: only a touched file's own edges and own folder can block,
 * never an ancestor folder or a pre-existing folder-shape diagnostic.
 */
type ChangedScope =
  | "file"
  | "own-folder"
  | "folder-budget"
  | "folder-importer"
  | "edge-cycle"
  | "never";

const CHANGED_SCOPE: Readonly<Record<string, ChangedScope>> = {
  G1: "edge-cycle",
  G2: "file",
  G4: "folder-importer",
  G5: "folder-budget",
  G8: "file",
  "S-5": "own-folder",
  "S-6": "file",
  "S-9": "never",
  "V-4": "never",
  "V-6": "never",
  // V-6b's diagnostic names the door file itself, so touching the barrel door
  // blocks; an edit that leaves the door untouched does not, because the door
  // is not in the touched set.
  "V-6b": "file",
  "N-1": "file",
  // N-3's duplicate-shape diagnostic names the second declaration's file, so a
  // touched declaration file blocks; a roster-coverage diagnostic names the
  // owner module, which the same scope still catches.
  "N-3": "file",
  // N-4's diagnostic names the offending FOLDER, not a file, so the scope is
  // the touched file's own folder: editing a file inside an unlicensed folder
  // blocks, editing a sibling folder does not.
  "N-4": "own-folder",
  "N-5": "file",
  "M-6": "file",
  "T-1": "file",
  "T-2": "file",
  // T-3's diagnostic names the offending test file itself, so touching that
  // test is what blocks; the seeded tautology proof exercises exactly this.
  "T-3": "file",
};

export interface ScopeOptions {
  /** The analyzed graph; G1 edge participation and G4 importers need it. */
  readonly graph?: ArchGraph;
  /** The touched tree's merged policy. */
  readonly policy?: ArchManifest;
  /** Test-file suffix; defaults to the policy's convention. */
  readonly testSuffix?: string;
}

/** The touched file's own folder: the only folder budget that can block. */
function ownFolders(touched: readonly string[]): ReadonlySet<string> {
  return new Set(touched.map((file) => path.posix.dirname(file)));
}

function isInside(folder: string, file: string): boolean {
  return file.startsWith(`${folder}/`);
}

function isTestPath(file: string, testSuffix: string): boolean {
  return file.endsWith(testSuffix);
}

/**
 * G4 blocks only when the touched file is a qualifying non-front-door importer
 * of the flagged folder under that folder's parent — exactly the edge set
 * `g4NcaViolations` counts. A front-door import is composition, an intra-owner
 * import is the owner's implementation, an importer outside the parent is a
 * G2/G8 case, and a top-level group is not a G4 folder; none can make the NCA
 * span.
 */
function importsFlaggedFolder(
  index: RuleIndex,
  testSuffix: string,
  touchedFile: string,
  folder: string,
): boolean {
  if (isTestPath(touchedFile, testSuffix) || !isG4ScopeFolder(index, folder)) {
    return false;
  }
  const parent = path.posix.dirname(folder);
  const importerFolder = path.posix.dirname(touchedFile);
  if (importerFolder !== parent && !isInside(parent, importerFolder)) {
    return false;
  }
  return index.productionEdges.some(
    (edge) => edge.from === touchedFile && isG4ReachIn(index, folder, edge),
  );
}

/**
 * The files on a value-or-type cycle inside one G1 SCC. The diagnostic names
 * either groups or owner folders; the ratchet needs the file-level component
 * so a file that merely lives in a cyclic group or owner folder does not block.
 * The diagnostic's structured `targetKind` selects the namespace; the target
 * text is never inspected.
 */
function cycleParticipantFiles(
  graph: ArchGraph,
  members: ReadonlySet<string>,
  kind: "group" | "owner",
  testSuffix: string,
): ReadonlySet<string> {
  const files = graph.files
    .filter((file) => {
      if (isTestPath(file.path, testSuffix)) {
        return false;
      }
      return kind === "owner"
        ? members.has(path.posix.dirname(file.path))
        : file.group !== null && members.has(file.group);
    })
    .map((file) => file.path);
  const nodes = new Set(files);
  const edges: (readonly [string, string])[] = [];
  for (const edge of graph.edges) {
    if (isTestPath(edge.from, testSuffix) || isTestPath(edge.to, testSuffix)) {
      continue;
    }
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) {
      continue;
    }
    edges.push([edge.from, edge.to]);
  }
  return new Set(stronglyConnectedComponents(files, edges).flat());
}

function touchesCycle(
  diagnostic: Diagnostic,
  touched: readonly string[],
  graph: ArchGraph,
  testSuffix: string,
): boolean {
  const members = new Set(
    diagnostic.target
      .split(",")
      .map((member) => member.trim())
      .filter((member) => member !== ""),
  );
  if (members.size === 0) {
    return false;
  }
  // A G1 diagnostic without a structured kind cannot be scoped safely; only
  // the rule itself sets the field, so this is defensive, never a fallback.
  if (diagnostic.targetKind === undefined) {
    return false;
  }
  const participants = cycleParticipantFiles(graph, members, diagnostic.targetKind, testSuffix);
  return touched.some((file) => participants.has(file));
}

function scopeMayBlock(
  diagnostic: Diagnostic,
  touched: readonly string[],
  touchedSet: ReadonlySet<string>,
  folders: ReadonlySet<string>,
  graph: ArchGraph | undefined,
  index: RuleIndex | undefined,
  testSuffix: string,
): boolean {
  if (diagnostic.set !== "hard") {
    return false;
  }
  // Unknown rules keep the safe file-level default: a diagnostic names a
  // touched file, never an ancestor folder.
  const scope = CHANGED_SCOPE[diagnostic.rule] ?? "file";
  if (scope === "file") {
    return touchedSet.has(diagnostic.file);
  }
  if (scope === "own-folder" || scope === "folder-budget") {
    return folders.has(diagnostic.file);
  }
  if (scope === "never") {
    return false;
  }
  if (graph === undefined || index === undefined) {
    return false;
  }
  if (scope === "folder-importer") {
    return touched.some((file) => importsFlaggedFolder(index, testSuffix, file, diagnostic.file));
  }
  return touchesCycle(diagnostic, touched, graph, testSuffix);
}

/**
 * The strict set scoped to the touched files. Rules map through
 * `CHANGED_SCOPE`: file-level diagnostics must name a touched file, folder
 * budgets and S-5 must name the touched file's own folder, G4 needs a touched
 * importer, G1 needs the touched file on a file cycle, and the folder-shape
 * rules (V-4, V-6, S-9) never block here. Report/review diagnostics never
 * enter `--changed`.
 */
export function scopeDiagnosticsToTouched(
  diagnostics: readonly Diagnostic[],
  touched: readonly string[],
  options: ScopeOptions = {},
): Diagnostic[] {
  if (touched.length === 0) {
    return [];
  }
  const touchedSet = new Set(touched);
  const folders = ownFolders(touched);
  const policy = options.policy;
  const testSuffix = options.testSuffix ?? policy?.conventions.testSuffix ?? ".test.ts";
  const index =
    options.graph === undefined || policy === undefined
      ? undefined
      : buildRuleIndex(options.graph, policy);
  return diagnostics.filter((diagnostic) =>
    scopeMayBlock(diagnostic, touched, touchedSet, folders, options.graph, index, testSuffix),
  );
}

export function hasStrictViolations(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((diagnostic) => diagnostic.set === "hard");
}
