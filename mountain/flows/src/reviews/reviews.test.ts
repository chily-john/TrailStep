import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import {
  loadOptionalProjectFlowStore,
  PROJECT_FLOW_STORE_LIMITS,
  REVIEW_WORKFLOW_STATUSES,
} from "./reviews.js";

async function writeFileAt(root: string, relativePath: string, content: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

describe("reviews band door", () => {
  it("exposes the shared review status vocabulary", () => {
    expect(REVIEW_WORKFLOW_STATUSES).toEqual(["completed", "blocked"]);
  });

  it("reports an absent .mountain/flows store explicitly without failing", async () => {
    const root = tmpProject("trailstep-project-flow-store-absent-");

    const store = await loadOptionalProjectFlowStore(root);

    expect(store.availability).toBe("absent");
    expect(store.digest).toContain("No project flow store yet (.mountain/flows is absent)");
    expect(store.digest).toContain("not a failure");
  });

  it("lists a present store with bounded files and marks truncation", async () => {
    const root = tmpProject("trailstep-project-flow-store-present-");
    await writeFileAt(root, ".mountain/flows/saved/flow.ts", "export const flow = 1;\n");
    for (let index = 0; index < 55; index += 1) {
      await writeFileAt(
        root,
        `.mountain/flows/bulk/file-${String(index).padStart(3, "0")}.ts`,
        "export const bulk = 1;\n",
      );
    }

    const store = await loadOptionalProjectFlowStore(root);

    expect(store.availability).toBe("present");
    expect(store.digest).toContain("Availability: present");
    expect(store.digest).toContain("Listing was truncated");
    expect(store.digest).toContain("Bounded file listing");
    expect(store.digest.length).toBeLessThanOrEqual(PROJECT_FLOW_STORE_LIMITS.maxDigestLength);
  });

  it("renders a distinct read-failure note when an existing store cannot be read", async () => {
    const root = tmpProject("trailstep-project-flow-store-unreadable-");
    const storeDirectory = join(root, ".mountain", "flows");
    await mkdir(storeDirectory, { recursive: true });
    await chmod(storeDirectory, 0o000);
    try {
      const store = await loadOptionalProjectFlowStore(root);

      expect(store.availability).toBe("absent");
      expect(store.digest).toContain("Availability: unreadable (read failure)");
      expect(store.digest).toContain("could not be read");
      expect(store.digest).not.toContain("No project flow store yet");
    } finally {
      await chmod(storeDirectory, 0o700);
    }
  });
});
