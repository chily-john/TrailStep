import type { ArchGraph } from "../engine/types.js";
import type { ArchManifest } from "../manifest.js";
import { createDiagnostic } from "./diagnostics.js";
import {
  buildRuleIndex,
  colocatedTestChildren,
  type FolderClass,
  folderClass,
  isFixturePath,
  logicalChildren,
  type RuleIndex,
} from "./graph-index.js";
import type { Diagnostic } from "./types.js";

/** One folder's measured logical width, sorted by folder path for stable output. */
export interface FolderWidth {
  readonly folder: string;
  readonly class: FolderClass;
  /** Production files plus subfolders; colocated tests never add to it. */
  readonly width: number;
  /** Colocated tests in this folder, reported separately and never width. */
  readonly tests: number;
}

/** All measured folder widths (logical children), excluding fixture subtrees. */
export function measureFolderWidths(index: RuleIndex): FolderWidth[] {
  return index.folders
    .filter((folder) => !isFixturePath(index, folder))
    .map((folder) => ({
      folder,
      class: folderClass(index, folder),
      width: logicalChildren(index, folder).length,
      tests: colocatedTestChildren(index, folder).length,
    }))
    .sort((left, right) => (left.folder < right.folder ? -1 : left.folder > right.folder ? 1 : 0));
}

/** The gate one folder class is measured against. */
export function folderWidthGate(manifest: ArchManifest, folder: FolderClass): number {
  return folder === "owner"
    ? manifest.budgets.folderWidth.owner.gate
    : manifest.budgets.folderWidth.bandRoot.gate;
}

/** The class as the diagnostic names it: a hyphenated adjective before `gate`. */
export function folderClassLabel(folder: FolderClass): string {
  return folder === "owner" ? "owner-folder" : "band-root";
}

/**
 * G5: logical children per folder — a production file or subfolder is one
 * child, and colocated tests never add a child (T-1 requires them; the
 * scorecard reports their count separately). Fixture entries are excluded. The
 * gate depends on the folder's class: an owner folder allows 8, a declared band
 * root (a manifest group root) allows 12.
 */
export function g5FolderWidth(graph: ArchGraph, manifest: ArchManifest): Diagnostic[] {
  const index = buildRuleIndex(graph, manifest);

  return measureFolderWidths(index)
    .filter((entry) => entry.width > folderWidthGate(manifest, entry.class))
    .map((entry) => {
      const gate = folderWidthGate(manifest, entry.class);
      return createDiagnostic(manifest, "G5", {
        file: entry.folder,
        target: `${entry.width} logical children`,
        message: `has ${entry.width} logical children; the ${folderClassLabel(entry.class)} gate is ${gate}.`,
      });
    });
}
