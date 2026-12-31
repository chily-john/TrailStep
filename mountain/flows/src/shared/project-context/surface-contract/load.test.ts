import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpProject } from "@trailstep/trailtest";

import { describe, expect, it } from "vitest";
import {
  loadSurfaceContract,
  SURFACE_CONTRACT_FAILURE_CODES,
  SURFACE_CONTRACT_PATH,
} from "./surface-contract.js";

const STEP_ID = "load-project-contracts";

function validDocument(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    surfaces: {
      web: {
        kind: "web",
        launch: { command: ["node", "server.mjs"] },
        readiness: { kind: "http", url: "http://127.0.0.1:{{port}}/" },
      },
    },
  };
}

async function writeAt(root: string, relativePath: string, content: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

describe("loadSurfaceContract", () => {
  it("returns present:false without throwing when the project, .mountain or file is absent", async () => {
    const noFile = tmpProject("trailstep-surface-absent-");
    const noMountain = tmpProject("trailstep-surface-no-mountain-");
    for (const projectDirectory of [noFile, noMountain, undefined]) {
      const result = await loadSurfaceContract({ projectDirectory, stepId: STEP_ID });
      expect(result).toEqual({ ok: true, present: false });
    }
  });

  it("loads and validates a present contract", async () => {
    const root = tmpProject("trailstep-surface-present-");
    await writeAt(root, SURFACE_CONTRACT_PATH, JSON.stringify(validDocument()));
    const result = await loadSurfaceContract({ projectDirectory: root, stepId: STEP_ID });
    expect(result.ok).toBe(true);
    if (!result.ok || !result.present) {
      return;
    }
    expect(result.contract.surfaces.web?.launch?.command).toEqual(["node", "server.mjs"]);
  });

  it("fails closed for malformed JSON, non-object documents and schema errors", async () => {
    const malformed = tmpProject("trailstep-surface-malformed-");
    await writeAt(malformed, SURFACE_CONTRACT_PATH, "{ not json");
    const malformedResult = await loadSurfaceContract({
      projectDirectory: malformed,
      stepId: STEP_ID,
    });
    expect(malformedResult.ok).toBe(false);
    if (!malformedResult.ok) {
      expect(malformedResult.failure.code).toBe(SURFACE_CONTRACT_FAILURE_CODES.invalid);
      expect(malformedResult.failure.details).toMatchObject({ reason: "malformed_json" });
    }

    const badDoc = tmpProject("trailstep-surface-bad-doc-");
    await writeAt(
      badDoc,
      SURFACE_CONTRACT_PATH,
      JSON.stringify({ schemaVersion: 1, surfaces: {} }),
    );
    const badResult = await loadSurfaceContract({ projectDirectory: badDoc, stepId: STEP_ID });
    expect(badResult.ok).toBe(false);
    if (!badResult.ok) {
      expect(badResult.failure.code).toBe(SURFACE_CONTRACT_FAILURE_CODES.invalid);
      expect(badResult.failure.details).toMatchObject({
        path: SURFACE_CONTRACT_PATH,
        field: "surfaces",
        reason: "empty_object",
      });
    }
  });

  it("returns a typed invalid failure for malformed tcp readiness URLs instead of throwing", async () => {
    const root = tmpProject("trailstep-surface-bad-tcp-");
    await writeAt(
      root,
      SURFACE_CONTRACT_PATH,
      JSON.stringify({
        schemaVersion: 1,
        surfaces: {
          web: {
            kind: "web",
            launch: { command: ["node", "server.mjs"] },
            readiness: { kind: "tcp", url: "tcp://[" },
          },
        },
      }),
    );
    const result = await loadSurfaceContract({ projectDirectory: root, stepId: STEP_ID });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe(SURFACE_CONTRACT_FAILURE_CODES.invalid);
      expect(result.failure.details).toMatchObject({
        path: SURFACE_CONTRACT_PATH,
        stepId: STEP_ID,
        field: "surfaces.web.readiness.url",
        reason: "invalid_url",
      });
    }
  });

  it("fails closed with contract_unreadable when the contract path cannot be read", async () => {
    const root = tmpProject("trailstep-surface-unreadable-");
    await mkdir(join(root, SURFACE_CONTRACT_PATH), { recursive: true });
    const result = await loadSurfaceContract({ projectDirectory: root, stepId: STEP_ID });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.code).toBe(SURFACE_CONTRACT_FAILURE_CODES.invalid);
      expect(result.failure.details).toMatchObject({ reason: "contract_unreadable" });
    }
  });
});
