import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { tmpProject } from "@trailstep/trailtest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const notifyMock = vi.hoisted(() => ({
  artifact: vi.fn(async (_name: string, _artifact: unknown): Promise<void> => undefined),
  progress: vi.fn(async (): Promise<void> => undefined),
  warning: vi.fn(async (): Promise<void> => undefined),
}));

vi.mock("@trailstep/authoring", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@trailstep/authoring")>();
  return { ...actual, notify: { ...actual.notify, ...notifyMock } };
});

import { executeValidationPlan } from "./execute.js";

beforeEach(() => {
  notifyMock.artifact.mockReset();
  notifyMock.artifact.mockResolvedValue(undefined);
});

const node = process.execPath;

describe("executeValidationPlan artifact diagnostics", () => {
  it("records a blocking finding when artifact notification throws", async () => {
    const target = tmpProject("trailstep-validation-execute-notify-throw-");
    const scratchDir = tmpProject("trailstep-validation-execute-notify-scratch-");
    await writeFile(
      join(target, "drive.cjs"),
      "require('node:fs').writeFileSync(process.env.ARTIFACTS_DIR + '/page.html', 'ok');",
      "utf8",
    );
    notifyMock.artifact.mockRejectedValueOnce(new Error("notify boom"));
    const result = await executeValidationPlan({
      plan: {
        targetCwd: target,
        tier: "surface",
        scratchDir,
        artifactsDir: undefined,
        verificationKeys: [],
        runSurface: true,
        timeoutMs: undefined,
        blockers: [],
      },
      verification: { schemaVersion: 1, source: "file", commands: {} },
      surfaceContract: {
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            drive: [{ id: "play", command: [node, "drive.cjs"] }],
            artifacts: { expect: [{ kind: "dom", glob: "*.html", required: true }] },
          },
        },
      },
    });
    expect(
      result.findings.some((finding) =>
        finding.summary.includes("Failed to notify surface artifact"),
      ),
    ).toBe(true);
    expect(result.artifacts).toHaveLength(1);
  });
});
