import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CliCommandError } from "../../command-contract/command-contract.js";
import { listSavedFlows, loadSavedFlow, savedFlowsDirectory, saveSavedFlow } from "./store.js";

async function tempProject(): Promise<string> {
  return mkdtemp(join(tmpdir(), "trailstep-saved-flow-store-"));
}

async function captureError(run: () => Promise<unknown>): Promise<CliCommandError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CliCommandError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected a CliCommandError.");
}

function descriptor(description = "A saved flow"): Record<string, unknown> {
  return {
    schemaVersion: 1,
    description,
    steps: [{ id: "first", use: "./workflow.mjs" }],
  };
}

describe("saved flow store", () => {
  it("treats an absent store directory as an empty catalog", async () => {
    const root = await tempProject();
    expect(savedFlowsDirectory(root)).toBe(join(root, ".mountain", "flows"));
    await expect(listSavedFlows(root)).resolves.toEqual([]);
    await expect(loadSavedFlow(root, "missing")).resolves.toBeUndefined();
  });

  it("saves atomically, loads, lists sorted top-level JSON and ignores non-JSON/subdirs", async () => {
    const root = await tempProject();
    const savedB = await saveSavedFlow(root, "beta", descriptor("Beta"));
    const savedA = await saveSavedFlow(root, "alpha", descriptor("Alpha"));
    expect(savedB.path).toBe(join(savedFlowsDirectory(root), "beta.json"));
    expect(savedA.descriptor.description).toBe("Alpha");

    const flowsDir = savedFlowsDirectory(root);
    await writeFile(join(flowsDir, "notes.md"), "not a flow", "utf8");
    await mkdir(join(flowsDir, "nested"));
    await writeFile(join(flowsDir, "nested", "child.ts"), "export {};", "utf8");

    const listed = await listSavedFlows(root);
    expect(listed.map((entry) => entry.name)).toEqual(["alpha", "beta"]);
    expect(listed[0]?.descriptor).toEqual(descriptor("Alpha"));
    await expect(loadSavedFlow(root, "alpha")).resolves.toMatchObject({
      name: "alpha",
      descriptor: descriptor("Alpha"),
    });
    const raw = await readFile(join(flowsDir, "alpha.json"), "utf8");
    expect(JSON.parse(raw)).toMatchObject({ schemaVersion: 1, description: "Alpha" });
    const leftovers = (await readdir(flowsDir)).filter((name) => name.endsWith(".tmp"));
    expect(leftovers).toEqual([]);
  });

  it("refuses to overwrite without force and overwrites with force", async () => {
    const root = await tempProject();
    await saveSavedFlow(root, "alpha", descriptor("Original"));
    const exists = await captureError(() => saveSavedFlow(root, "alpha", descriptor("Changed")));
    expect(exists.code).toBe("saved_flow_exists");
    expect((await loadSavedFlow(root, "alpha"))?.descriptor.description).toBe("Original");

    const forced = await saveSavedFlow(root, "alpha", descriptor("Changed"), { force: true });
    expect(forced.descriptor.description).toBe("Changed");
    expect((await loadSavedFlow(root, "alpha"))?.descriptor.description).toBe("Changed");
  });

  it("leaves an existing file and no temp files when a save descriptor is invalid", async () => {
    const root = await tempProject();
    await saveSavedFlow(root, "alpha", descriptor("Original"));
    const invalid = await captureError(() =>
      saveSavedFlow(root, "alpha", { schemaVersion: 2, steps: [] }, { force: true }),
    );
    expect(invalid.code).toBe("saved_flow_invalid");
    expect((await loadSavedFlow(root, "alpha"))?.descriptor.description).toBe("Original");
    const entries = await readdir(savedFlowsDirectory(root));
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("rejects unsafe save/load names before touching the filesystem", async () => {
    const root = await tempProject();
    for (const name of ["../escape", "Bad", ".hidden", "a/b", "/abs", "x".repeat(129), ""]) {
      const saveError = await captureError(() => saveSavedFlow(root, name, descriptor()));
      expect(saveError.code).toBe("saved_flow_invalid");
      expect(saveError.details).toMatchObject({ reason: "invalid_saved_flow_name" });
      const loadError = await captureError(() => loadSavedFlow(root, name));
      expect(loadError.code).toBe("saved_flow_invalid");
      expect(loadError.details).toMatchObject({ reason: "invalid_saved_flow_name" });
    }
    await expect(readdir(join(root, ".mountain"))).rejects.toThrow();
  });

  it("fails closed on malformed JSON, unsafe file names, non-regular entries and unreadable files", async () => {
    const root = await tempProject();
    const flowsDir = savedFlowsDirectory(root);
    await mkdir(flowsDir, { recursive: true });
    await writeFile(join(flowsDir, "broken.json"), "{bad", "utf8");

    const listError = await captureError(() => listSavedFlows(root));
    expect(listError.code).toBe("saved_flow_invalid");
    expect(listError.details).toMatchObject({ reason: "malformed_json" });
    const loadError = await captureError(() => loadSavedFlow(root, "broken"));
    expect(loadError.code).toBe("saved_flow_invalid");

    const root2 = await tempProject();
    const dir2 = savedFlowsDirectory(root2);
    await mkdir(join(dir2, "unsafe.json"), { recursive: true });
    const unsafeName = await captureError(() => listSavedFlows(root2));
    expect(unsafeName.code).toBe("saved_flow_invalid");
    expect(unsafeName.details).toMatchObject({ reason: "non_regular_entry" });

    const root3 = await tempProject();
    const dir3 = savedFlowsDirectory(root3);
    await mkdir(dir3, { recursive: true });
    const invalid = JSON.stringify({ schemaVersion: 1, steps: [{ id: "Bad", use: "x" }] });
    await writeFile(join(dir3, "Bad.json"), invalid, "utf8");
    const unsafeNameOnly = await captureError(() => listSavedFlows(root3));
    expect(unsafeNameOnly.code).toBe("saved_flow_invalid");
    expect(unsafeNameOnly.details).toMatchObject({
      reason: "invalid_saved_flow_name",
    });
  });

  it("rejects symlinked entries and symlinked store paths", async () => {
    const root = await tempProject();
    const outside = join(root, "outside.json");
    await writeFile(outside, JSON.stringify(descriptor()), "utf8");
    const flowsDir = savedFlowsDirectory(root);
    await mkdir(flowsDir, { recursive: true });
    await symlink(outside, join(flowsDir, "linked.json"));
    const listError = await captureError(() => listSavedFlows(root));
    expect(listError.code).toBe("saved_flow_invalid");
    expect(listError.details).toMatchObject({ reason: "symlink_entry" });
    const loadError = await captureError(() => loadSavedFlow(root, "linked"));
    expect(loadError.code).toBe("saved_flow_invalid");
    expect(loadError.details).toMatchObject({ reason: "symlink_entry" });

    const symlinkRoot = await tempProject();
    const realOutside = await tempProject();
    await mkdir(join(realOutside, "flows"), { recursive: true });
    await mkdir(join(symlinkRoot, ".mountain"), { recursive: true });
    await symlink(join(realOutside, "flows"), join(symlinkRoot, ".mountain", "flows"));
    const storeError = await captureError(() => listSavedFlows(symlinkRoot));
    expect(storeError.code).toBe("saved_flow_invalid");
    expect(storeError.details).toMatchObject({ reason: "symlink_store_path" });

    const mountainSymlinkRoot = await tempProject();
    const realMountain = await tempProject();
    await mkdir(join(realMountain, "flows"), { recursive: true });
    await symlink(realMountain, join(mountainSymlinkRoot, ".mountain"));
    const mountainError = await captureError(() => listSavedFlows(mountainSymlinkRoot));
    expect(mountainError.code).toBe("saved_flow_invalid");
    expect(mountainError.details).toMatchObject({ reason: "symlink_store_path" });

    const targetRoot = await tempProject();
    await saveSavedFlow(targetRoot, "alpha", descriptor("Original"));
    const targetPath = join(savedFlowsDirectory(targetRoot), "alpha.json");
    const linkedRoot = await tempProject();
    const targetOutside = join(linkedRoot, "outside.json");
    await writeFile(targetOutside, JSON.stringify(descriptor("Outside")), "utf8");
    const linkedDir = savedFlowsDirectory(linkedRoot);
    await mkdir(linkedDir, { recursive: true });
    await symlink(targetOutside, join(linkedDir, "alpha.json"));
    const forceError = await captureError(() =>
      saveSavedFlow(linkedRoot, "alpha", descriptor("Forced"), { force: true }),
    );
    expect(forceError.code).toBe("saved_flow_invalid");
    expect(forceError.details).toMatchObject({ reason: "symlink_target" });
    expect(JSON.parse(await readFile(targetOutside, "utf8"))).toMatchObject({
      description: "Outside",
    });
    await expect(readFile(targetPath, "utf8")).resolves.toContain("Original");
  });
});
