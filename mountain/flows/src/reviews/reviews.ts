/**
 * Front door for the review/retro workflow band.
 *
 * The band groups the review/retro workflows (`project-review`, `retro`) and
 * the bounded `implementationLoop` workflow under one declared architecture
 * group root so `mountain/flows/src` keeps legal G5 owner-folder width. This
 * door owns the shared review workflow status vocabulary and the bounded
 * optional `.mountain/flows` store reader reused by the review and retro
 * workflows.
 */
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** Shared terminal status vocabulary for review and retro workflow outputs. */
export const REVIEW_WORKFLOW_STATUSES = ["completed", "blocked"] as const;

/** Terminal status accepted by review and retro workflow outputs. */
export type ReviewWorkflowStatus = (typeof REVIEW_WORKFLOW_STATUSES)[number];

/** Where the project-owned `.mountain/flows` store stood for a review/retro run. */
export type ProjectFlowStoreAvailability = "present" | "absent";

/** Bounded reads for the optional project-owned `.mountain/flows` store. */
export const PROJECT_FLOW_STORE_LIMITS = {
  maxFiles: 50,
  maxDepth: 3,
  maxDigestLength: 8_000,
} as const;

/** Bounded optional project flow store digest for a review/retro prompt. */
export interface OptionalProjectFlowStore {
  readonly availability: ProjectFlowStoreAvailability;
  readonly digest: string;
}

/**
 * Reads a bounded listing of `.mountain/flows` when present. Absence is
 * explicit ("no project flow store yet") and not a failure; a read failure on
 * an existing store is rendered as a distinct read-failure note rather than
 * being conflated with absence, and never fails the workflow.
 */
export async function loadOptionalProjectFlowStore(
  projectDirectory: string | undefined,
): Promise<OptionalProjectFlowStore> {
  if (projectDirectory === undefined || projectDirectory.trim().length === 0) {
    return {
      availability: "absent",
      digest: absentProjectFlowStoreDigest("no project directory was available"),
    };
  }
  const root = join(projectDirectory, ".mountain", "flows");
  try {
    await readdir(root, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return {
        availability: "absent",
        digest: absentProjectFlowStoreDigest(".mountain/flows is absent"),
      };
    }
    return {
      availability: "absent",
      digest: unreadableProjectFlowStoreDigest(code ?? "unknown"),
    };
  }

  const files: string[] = [];
  let truncated = false;
  const walk = async (directory: string, prefix: string, depth: number): Promise<void> => {
    if (truncated) {
      return;
    }
    if (depth > PROJECT_FLOW_STORE_LIMITS.maxDepth) {
      truncated = true;
      return;
    }
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      truncated = true;
      return;
    }
    const sorted = [...entries].sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of sorted) {
      if (files.length >= PROJECT_FLOW_STORE_LIMITS.maxFiles) {
        truncated = true;
        return;
      }
      const relative = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(join(directory, entry.name), relative, depth + 1);
        continue;
      }
      if (entry.isFile()) {
        files.push(relative);
      }
    }
  };
  await walk(root, "", 0);

  const lines: string[] = [
    "## Project flow store (.mountain/flows)",
    "",
    "Availability: present",
    files.length === 0
      ? "The project flow store directory exists but contains no saved flow files."
      : `Bounded file listing (${files.length}${truncated ? "+" : ""}):`,
    ...files.map((file) => `- .mountain/flows/${file}`),
    ...(truncated ? ["Listing was truncated at the bounded file or depth limit."] : []),
  ];
  return {
    availability: "present",
    digest: boundDigest(lines.join("\n"), PROJECT_FLOW_STORE_LIMITS.maxDigestLength),
  };
}

function absentProjectFlowStoreDigest(reason: string): string {
  return boundDigest(
    [
      "## Project flow store (.mountain/flows)",
      "",
      "Availability: absent",
      `No project flow store yet (${reason}). Report this absence explicitly as "no project flow store yet"; it is not a failure. Review the explicit scope and paths instead.`,
    ].join("\n"),
    PROJECT_FLOW_STORE_LIMITS.maxDigestLength,
  );
}

function unreadableProjectFlowStoreDigest(code: string): string {
  return boundDigest(
    [
      "## Project flow store (.mountain/flows)",
      "",
      "Availability: unreadable (read failure)",
      `The project flow store exists or may exist, but it could not be read (${code}). This is a read failure, not evidence that no project flow store exists. Report the read failure explicitly; review the explicit scope and paths instead.`,
    ].join("\n"),
    PROJECT_FLOW_STORE_LIMITS.maxDigestLength,
  );
}

function boundDigest(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  const suffix = "\n...(digest truncated)";
  return text.slice(0, Math.max(0, maxLength - suffix.length)) + suffix;
}
