import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { tmpProject } from "@trailstep/trailtest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const notifyMock = vi.hoisted(() => ({
  artifact: vi.fn(async (_name: string, _artifact: unknown): Promise<void> => undefined),
  progress: vi.fn(async (): Promise<void> => undefined),
  warning: vi.fn(async (): Promise<void> => undefined),
}));

const fsControl = vi.hoisted(() => ({
  copyFile: undefined as ((source: string, destination: string) => Promise<void>) | undefined,
}));

vi.mock("@trailstep/authoring", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@trailstep/authoring")>();
  return { ...actual, notify: { ...actual.notify, ...notifyMock } };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    copyFile: async (
      source: Parameters<typeof actual.copyFile>[0],
      destination: Parameters<typeof actual.copyFile>[1],
    ) => {
      if (fsControl.copyFile !== undefined) {
        await fsControl.copyFile(String(source), String(destination));
        return;
      }
      await actual.copyFile(source, destination);
    },
  };
});

vi.mock("../shared/validation/validation.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/validation/validation.js")>();
  return { ...actual, CLEANUP_TIMEOUT_MS: 40 };
});

import { executeValidationPlan } from "./execute.js";

beforeEach(() => {
  notifyMock.artifact.mockReset();
  notifyMock.artifact.mockResolvedValue(undefined);
  fsControl.copyFile = undefined;
});

const node = process.execPath;

const ARTIFACT_DRIVE =
  "require('node:fs').writeFileSync(process.env.ARTIFACTS_DIR + '/page.html', 'ok');";

function surfaceContract(): NonNullable<
  Parameters<typeof executeValidationPlan>[0]["surfaceContract"]
> {
  return {
    schemaVersion: 1,
    surfaces: {
      cli: {
        kind: "cli",
        cwd: ".",
        drive: [{ id: "play", command: [node, "drive.cjs"] }],
        artifacts: { expect: [{ kind: "dom", glob: "*.html", required: true }] },
      },
    },
  };
}

async function artifactFixture(prefix: string): Promise<{
  readonly target: string;
  readonly scratchDir: string;
}> {
  const target = tmpProject(`${prefix}target-`);
  const scratchDir = tmpProject(`${prefix}scratch-`);
  await writeFile(join(target, "drive.cjs"), ARTIFACT_DRIVE, "utf8");
  return { target, scratchDir };
}

function runSurfaceExecution(options: {
  readonly target: string;
  readonly scratchDir: string;
  readonly artifactsDir?: string;
}) {
  return executeValidationPlan({
    plan: {
      targetCwd: options.target,
      tier: "surface",
      scratchDir: options.scratchDir,
      artifactsDir: options.artifactsDir,
      verificationKeys: [],
      runSurface: true,
      timeoutMs: undefined,
      blockers: [],
    },
    verification: { schemaVersion: 1, source: "file", commands: {} },
    surfaceContract: surfaceContract(),
  });
}

async function findOwnedTempDirs(root: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = join(directory, entry.name);
      if (entry.name === "tmp") found.push(full);
      await walk(full);
    }
  }
  await walk(root);
  return found;
}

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

  it("records a blocking finding when artifact copy is rejected and removes owned temp dirs", async () => {
    const { target, scratchDir } = await artifactFixture(
      "trailstep-validation-execute-copy-reject-",
    );
    const overrideRoot = tmpProject("trailstep-validation-execute-copy-override-");
    const blockedOverride = join(overrideRoot, "not-a-directory");
    await writeFile(blockedOverride, "file", "utf8");
    const result = await runSurfaceExecution({
      target,
      scratchDir,
      artifactsDir: blockedOverride,
    });
    const copyFinding = result.findings.find((finding) =>
      finding.summary.includes("Failed to copy surface artifact"),
    );
    expect(copyFinding).toMatchObject({ severity: "blocking" });
    expect(copyFinding?.summary).toContain("page.html");
    expect(result.artifacts).toEqual([]);
    expect(await findOwnedTempDirs(scratchDir)).toEqual([]);
  });

  it("records a blocking finding when artifact copy times out and removes owned temp dirs", async () => {
    const { target, scratchDir } = await artifactFixture(
      "trailstep-validation-execute-copy-timeout-",
    );
    const overrideDir = tmpProject("trailstep-validation-execute-copy-timeout-override-");
    fsControl.copyFile = () => new Promise<void>(() => undefined);
    const result = await runSurfaceExecution({
      target,
      scratchDir,
      artifactsDir: overrideDir,
    });
    const copyFinding = result.findings.find((finding) =>
      finding.summary.includes("Timed out copying surface artifact"),
    );
    expect(copyFinding).toMatchObject({ severity: "blocking" });
    expect(copyFinding?.summary).toContain("page.html");
    expect(result.artifacts).toEqual([]);
    expect(await findOwnedTempDirs(scratchDir)).toEqual([]);
    expect(await readdir(join(overrideDir, "cli"))).toEqual([]);
  });

  it("records a blocking finding when artifact notification times out and removes owned temp dirs", async () => {
    const { target, scratchDir } = await artifactFixture(
      "trailstep-validation-execute-notify-timeout-",
    );
    notifyMock.artifact.mockImplementation(() => new Promise<void>(() => undefined));
    const result = await runSurfaceExecution({ target, scratchDir });
    const notifyFinding = result.findings.find((finding) =>
      finding.summary.includes("Timed out notifying surface artifact"),
    );
    expect(notifyFinding).toMatchObject({ severity: "blocking" });
    expect(notifyFinding?.summary).toContain("page.html");
    expect(result.artifacts).toHaveLength(1);
    expect(await findOwnedTempDirs(scratchDir)).toEqual([]);
  });
});
