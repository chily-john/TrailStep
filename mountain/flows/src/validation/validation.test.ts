import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { runWorkflow, tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import { normalizeValidationInput } from "./contracts.js";
import { executeValidationPlan } from "./execute.js";
import { buildValidationPlan } from "./plan.js";
import { validation } from "./validation.js";

const node = process.execPath;

const trailstepConfig = {
  version: 1,
  customProviders: { local: { binary: "local-agent" } },
  agents: { default: [{ provider: "local" }] },
} as const;

async function writeAt(root: string, relativePath: string, content: string): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

async function writeJson(root: string, relativePath: string, value: unknown): Promise<void> {
  await writeAt(root, relativePath, `${JSON.stringify(value, null, 2)}\n`);
}

function verificationCommands(
  overrides: Partial<
    Record<"edit" | "focusedTests" | "fullGate" | "realSurface" | "generatedSync", string>
  > = {},
) {
  const pass = 'node -e "process.exit(0)"';
  return {
    edit: pass,
    focusedTests: pass,
    fullGate: pass,
    realSurface: pass,
    generatedSync: pass,
    ...overrides,
  };
}

async function writeContract(
  root: string,
  overrides: Parameters<typeof verificationCommands>[0] = {},
): Promise<void> {
  await writeJson(root, ".mountain/verification.json", {
    schemaVersion: 1,
    commands: verificationCommands(overrides),
  });
}

function validationContractsState(
  commands: Record<string, string>,
  surface:
    | { readonly ok: true; readonly present: false }
    | {
        readonly ok: true;
        readonly present: true;
        readonly contract: {
          readonly schemaVersion: 1;
          readonly surfaces: Readonly<
            Record<string, { readonly kind: "cli"; readonly cwd: string }>
          >;
        };
      } = { ok: true, present: false },
) {
  return {
    schemaVersion: 1 as const,
    consumer: "validation" as const,
    snapshot: {
      schemaVersion: 1 as const,
      consumer: "validation" as const,
      architecture: { mode: "skipped" as const },
      verification: {
        ok: true as const,
        contract: {
          schemaVersion: 1 as const,
          source: "file" as const,
          commands,
        },
      },
      surface,
    },
    sections: {
      verification:
        "## Project verification contract\n\nSource: file (.mountain/verification.json)",
      surface: "## Project surface contract\n\nSource: none",
    },
  };
}

async function runValidation(
  cwd: string,
  input: {
    tier: "focused" | "gate" | "surface" | "preflight";
    artifactsDir?: string;
    timeoutMs?: number;
  },
  runName: string,
) {
  const result = await runWorkflow({
    workflow: validation,
    input,
    runName,
    cwd,
    trailstepConfig,
  });
  expect(result.status).toBe("success");
  if (result.status !== "success") {
    throw new Error(result.failure.message);
  }
  return result;
}

async function failValidationRunAtCompletedStep(options: {
  readonly cwd: string;
  readonly input: { readonly tier: "focused" | "gate" | "surface" | "preflight" };
  readonly completedStepId: string;
  readonly runName: string;
}): Promise<{ readonly runDir: string; readonly state: Record<string, unknown> }> {
  let savedState: string | undefined;
  const failed = await runWorkflow({
    workflow: validation,
    input: options.input,
    runName: options.runName,
    cwd: options.cwd,
    trailstepConfig,
    eventSink: async (event) => {
      if (event.type !== "step.completed" || event.stepId !== options.completedStepId) {
        return;
      }
      const runDir = join(options.cwd, ".trailstep", "runs", event.runId);
      const statePath = join(runDir, "state.json");
      savedState = await readFile(statePath, "utf8");
      await rm(statePath, { force: true });
      await mkdir(statePath, { recursive: true });
    },
  });
  expect(failed.status).toBe("failure");
  if (failed.status !== "failure") {
    throw new Error(`expected sabotage failure, received ${failed.status}`);
  }
  if (savedState === undefined) {
    throw new Error(`run never completed ${options.completedStepId}`);
  }
  return {
    runDir: failed.runDir,
    state: JSON.parse(savedState) as Record<string, unknown>,
  };
}

async function restoreFailedRunState(options: {
  readonly cwd: string;
  readonly runDir: string;
  readonly state: Record<string, unknown>;
}): Promise<void> {
  const statePath = join(options.runDir, "state.json");
  await rm(statePath, { recursive: true, force: true });
  await writeFile(statePath, `${JSON.stringify(options.state, null, 2)}\n`, "utf8");
  await rm(join(options.cwd, ".mountain"), { recursive: true, force: true });
}

const SERVER_SCRIPT = `
const http = require("node:http");
const port = Number(process.env.PORT);
const server = http.createServer((_req, res) => { res.statusCode = 200; res.end("ok"); });
server.listen(port, "127.0.0.1");
`;

const DRIVE_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
async function main() {
  const response = await fetch("http://127.0.0.1:" + process.env.PORT + "/");
  if (response.status !== 200) process.exit(2);
  fs.writeFileSync(path.join(process.env.ARTIFACTS_DIR, "page.html"), "<html>ok</html>");
  fs.writeFileSync(path.join(process.env.ARTIFACTS_DIR, "shot.png"), Buffer.from([137, 80, 78, 71]));
}
main().catch(() => process.exit(1));
`;

const SIM_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const size = Number(args[args.length - 1]);
const seedIndex = args.indexOf("--seed");
const seed = seedIndex >= 0 ? Number(args[seedIndex + 1]) : 0;
const output = process.env.SURFACE_METRICS_PATH;
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify({ size, seed }));
console.log("SIMULATED", size);
`;

const WRITE_ARTIFACT_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
fs.writeFileSync(path.join(process.env.ARTIFACTS_DIR, "page.html"), "<html>ok</html>");
`;

describe("validation workflow", () => {
  it("validates input bounds and tiers", () => {
    const cwd = tmpProject("trailstep-validation-bounds-");
    expect(normalizeValidationInput({ tier: "focused" }, cwd)).toMatchObject({
      ok: true,
      input: { tier: "focused", targetCwd: cwd },
    });
    const badTimeout = normalizeValidationInput({ tier: "focused", timeoutMs: 0 }, cwd);
    expect(badTimeout.ok).toBe(false);
    if (!badTimeout.ok) {
      expect(badTimeout.finding.summary).toContain("validation_input_invalid");
    }
    const badTier = normalizeValidationInput({ tier: "bogus" }, cwd);
    expect(badTier.ok).toBe(false);
    const missingTier = normalizeValidationInput({}, cwd);
    expect(missingTier.ok).toBe(false);
    const emptyDir = normalizeValidationInput({ tier: "focused", artifactsDir: "  " }, cwd);
    expect(emptyDir.ok).toBe(false);
    const tooLong = normalizeValidationInput(
      { tier: "focused", targetCwd: "x".repeat(5_000) },
      cwd,
    );
    expect(tooLong.ok).toBe(false);
  });

  it("runs focused and gate tiers through the shared runner with runner provenance", async () => {
    const focusedRoot = tmpProject("trailstep-validation-focused-");
    await writeContract(focusedRoot, {
      focusedTests: "node -e \"console.log('FOCUSED_OK')\"",
    });
    const focused = await runValidation(focusedRoot, { tier: "focused" }, "validation-focused-ok");
    expect(focused.output.status).toBe("completed");
    expect(focused.output.findings).toEqual([]);
    expect(focused.output.checks).toHaveLength(1);
    expect(focused.output.checks[0]).toMatchObject({ passed: true, provenance: "runner" });
    expect(focused.output.commands[0]).toMatchObject({
      source: "verification",
      key: "focusedTests",
      passed: true,
      classification: "passed",
    });

    const gateRoot = tmpProject("trailstep-validation-gate-fail-");
    await writeContract(gateRoot, {
      fullGate: "node -e \"console.error('GATE_BOOM'); process.exit(3)\"",
    });
    const gate = await runValidation(gateRoot, { tier: "gate" }, "validation-gate-fail");
    expect(gate.output.status).toBe("blocked");
    expect(gate.output.checks).toHaveLength(1);
    expect(gate.output.checks[0]?.passed).toBe(false);
    expect(gate.output.checks[0]?.provenance).toBe("runner");
    expect(gate.output.findings).toHaveLength(1);
    expect(gate.output.findings[0]).toMatchObject({ severity: "blocking" });
    expect(gate.output.findings[0]?.summary).toContain('Verification command "fullGate" failed');
    expect(gate.output.commands[0]).toMatchObject({
      source: "verification",
      key: "fullGate",
      classification: "failed",
      passed: false,
      reason: "nonzero_exit",
    });
  });

  it("blocks vacuous, skipped and timed-out verification commands", async () => {
    const vacuousRoot = tmpProject("trailstep-validation-vacuous-");
    await writeContract(vacuousRoot, {
      focusedTests: "node -e \"console.log('No test files found')\"",
    });
    const vacuous = await runValidation(vacuousRoot, { tier: "focused" }, "validation-vacuous");
    expect(vacuous.output.status).toBe("blocked");
    expect(vacuous.output.checks[0]?.passed).toBe(false);
    expect(vacuous.output.findings[0]?.summary).toContain("vacuous");

    const skipped = await executeValidationPlan({
      plan: {
        targetCwd: vacuousRoot,
        tier: "focused",
        scratchDir: undefined,
        artifactsDir: undefined,
        verificationKeys: ["focusedTests"],
        runSurface: false,
        timeoutMs: undefined,
        blockers: [],
      },
      verification: {
        schemaVersion: 1,
        source: "file",
        commands: { focusedTests: "rm -rf dist" },
      },
      surfaceContract: undefined,
    });
    expect(skipped.checks[0]).toMatchObject({ passed: false, provenance: "runner" });
    expect(skipped.commands[0]).toMatchObject({
      classification: "skipped",
      passed: false,
    });
    expect(skipped.findings[0]?.summary).toContain("skipped");

    const timeoutRoot = tmpProject("trailstep-validation-timeout-");
    await writeContract(timeoutRoot, {
      focusedTests: 'node -e "setTimeout(function(){}, 5000)"',
    });
    const timedOut = await runValidation(
      timeoutRoot,
      { tier: "focused", timeoutMs: 50 },
      "validation-timeout",
    );
    expect(timedOut.output.status).toBe("blocked");
    expect(timedOut.output.commands[0]).toMatchObject({ reason: "timeout", passed: false });
    expect(timedOut.output.findings[0]?.summary).toContain("timed out");
  });

  it("falls back to package.json scripts and blocks an empty contract instead of passing", async () => {
    const fallbackRoot = tmpProject("trailstep-validation-fallback-");
    await writeJson(fallbackRoot, "package.json", {
      name: "validation-fallback-fixture",
      private: true,
      scripts: { "test:fast": "node -e \"console.log('FALLBACK_OK')\"" },
    });
    const fallback = await runValidation(
      fallbackRoot,
      { tier: "focused" },
      "validation-fallback-run",
    );
    expect(fallback.output.status).toBe("completed");
    expect(fallback.output.checks[0]).toMatchObject({
      command: "pnpm run test:fast",
      passed: true,
      provenance: "runner",
    });

    const emptyRoot = tmpProject("trailstep-validation-empty-");
    const empty = await runValidation(emptyRoot, { tier: "focused" }, "validation-empty-run");
    expect(empty.output.status).toBe("blocked");
    expect(empty.output.checks).toEqual([]);
    expect(empty.output.commands).toEqual([]);
    expect(empty.output.findings[0]?.summary).toContain("validation_contract_empty");

    const unrelatedRoot = tmpProject("trailstep-validation-unrelated-scripts-");
    await writeJson(unrelatedRoot, "package.json", {
      name: "validation-unrelated-fixture",
      private: true,
      scripts: { hello: 'node -e "process.exit(0)"' },
    });
    const unrelated = await runValidation(
      unrelatedRoot,
      { tier: "gate" },
      "validation-unrelated-run",
    );
    expect(unrelated.output.status).toBe("blocked");
    expect(unrelated.output.findings[0]?.summary).toContain("validation_contract_empty");
  });

  it("fails closed with typed blocking findings for malformed contracts", async () => {
    const badVerification = tmpProject("trailstep-validation-bad-verification-");
    await writeAt(badVerification, ".mountain/verification.json", "{ not json");
    const verificationResult = await runValidation(
      badVerification,
      { tier: "focused" },
      "validation-malformed-verification",
    );
    expect(verificationResult.output.status).toBe("blocked");
    expect(verificationResult.output.checks).toEqual([]);
    expect(verificationResult.output.findings[0]?.summary).toContain(
      "verification_contract_invalid",
    );

    const badSurface = tmpProject("trailstep-validation-bad-surface-");
    await writeContract(badSurface);
    await writeAt(badSurface, ".mountain/validation.json", "{ not json");
    const surfaceResult = await runValidation(
      badSurface,
      { tier: "surface" },
      "validation-malformed-surface",
    );
    expect(surfaceResult.output.status).toBe("blocked");
    expect(surfaceResult.output.checks).toEqual([]);
    expect(
      surfaceResult.output.findings.some((finding) =>
        finding.summary.includes("surface_contract_invalid"),
      ),
    ).toBe(true);
  });

  it("surface tier falls back to realSurface when the surface contract is missing", async () => {
    const root = tmpProject("trailstep-validation-surface-fallback-");
    await writeContract(root, { realSurface: "node -e \"console.log('REAL_SURFACE')\"" });
    const result = await runValidation(root, { tier: "surface" }, "validation-surface-fallback");
    expect(result.output.status).toBe("completed");
    expect(result.output.checks).toHaveLength(1);
    expect(result.output.commands[0]).toMatchObject({
      source: "verification",
      key: "realSurface",
      passed: true,
    });
  });

  it("preflight runs fullGate plus realSurface or the surface contract", async () => {
    const fallbackRoot = tmpProject("trailstep-validation-preflight-fallback-");
    await writeContract(fallbackRoot);
    const fallback = await runValidation(
      fallbackRoot,
      { tier: "preflight" },
      "validation-preflight-fallback",
    );
    expect(fallback.output.status).toBe("completed");
    expect(fallback.output.checks).toHaveLength(2);
    expect(
      fallback.output.commands.map((command) =>
        command.source === "verification" ? command.key : undefined,
      ),
    ).toEqual(["fullGate", "realSurface"]);

    const contractRoot = tmpProject("trailstep-validation-preflight-surface-");
    await writeContract(contractRoot, {
      fullGate: "node -e \"console.log('FULL_GATE')\"",
      realSurface: 'node -e "process.exit(9)"',
    });
    await writeAt(contractRoot, "drive.cjs", WRITE_ARTIFACT_SCRIPT);
    await writeJson(contractRoot, ".mountain/validation.json", {
      schemaVersion: 1,
      surfaces: {
        cli: {
          kind: "cli",
          cwd: ".",
          drive: [{ id: "play", command: [node, "drive.cjs"] }],
          artifacts: { expect: [{ kind: "dom", glob: "*.html", required: true }] },
        },
      },
    });
    const combined = await runValidation(
      contractRoot,
      { tier: "preflight" },
      "validation-preflight-surface",
    );
    expect(combined.output.status).toBe("completed");
    expect(combined.output.checks).toHaveLength(2);
    expect(combined.output.commands[0]).toMatchObject({
      source: "verification",
      key: "fullGate",
    });
    expect(combined.output.commands[1]).toMatchObject({
      source: "surface",
      surfaceId: "cli",
      phase: "drive",
    });
    expect(
      combined.output.commands.some(
        (command) => command.source === "verification" && command.key === "realSurface",
      ),
    ).toBe(false);
  });

  it("surface tier launches, waits for readiness, drives, simulates bounded sizes and notifies artifacts", async () => {
    const root = tmpProject("trailstep-validation-surface-");
    await writeContract(root);
    await writeAt(root, "server.cjs", SERVER_SCRIPT);
    await writeAt(root, "drive.cjs", DRIVE_SCRIPT);
    await writeAt(root, "sim.cjs", SIM_SCRIPT);
    await writeJson(root, ".mountain/validation.json", {
      schemaVersion: 1,
      surfaces: {
        web: {
          kind: "web",
          cwd: ".",
          launch: { command: [node, "server.cjs"] },
          readiness: { kind: "http", url: "http://127.0.0.1:{{port}}/", timeoutMs: 5_000 },
          drive: [
            {
              id: "play",
              command: [node, "drive.cjs"],
              timeoutMs: 5_000,
              expect: { exitCode: 0 },
            },
          ],
          simulations: [
            {
              id: "bots",
              command: [node, "sim.cjs"],
              sizes: [1_000, 5],
              seedFlag: "--seed",
              seed: 42,
              metricsPath: "{{artifacts}}/metrics.json",
              timeoutMs: 10_000,
            },
          ],
          artifacts: {
            expect: [
              { kind: "screenshot", glob: "*.png", mediaType: "image/png", required: true },
              { kind: "dom", glob: "*.html", required: true },
              {
                kind: "metrics",
                glob: "metrics.json",
                mediaType: "application/json",
                required: true,
              },
            ],
          },
          timeoutMs: 15_000,
        },
      },
    });

    const result = await runValidation(root, { tier: "surface" }, "validation-surface-full");
    expect(result.output.status).toBe("completed");
    expect(result.output.findings).toEqual([]);
    expect(result.output.checks.length).toBe(4);
    expect(result.output.checks.every((check) => check.provenance === "runner")).toBe(true);
    expect(result.output.checks.every((check) => check.passed)).toBe(true);
    const simulationCommands = result.output.commands
      .filter((command) => command.phase === "simulation")
      .map((command) => command.size);
    expect(simulationCommands).toEqual([5, 1_000]);
    expect(result.output.artifacts.some((artifact) => artifact.mediaType === "image/png")).toBe(
      true,
    );
    expect(result.output.artifacts.some((artifact) => artifact.mediaType === "text/html")).toBe(
      true,
    );
    const metricsArtifact = result.output.artifacts.find((artifact) =>
      artifact.path.endsWith("metrics.json"),
    );
    expect(metricsArtifact).toBeDefined();
    const metrics = JSON.parse(await readFile(metricsArtifact?.path ?? "", "utf8")) as {
      size: number;
      seed: number;
    };
    expect(metrics).toEqual({ size: 1_000, seed: 42 });
    expect(result.events.some((event) => event.type === "step.artifact")).toBe(true);
    for (const artifact of result.output.artifacts) {
      expect(existsSync(artifact.path)).toBe(true);
    }
  });

  it("honors a contained artifactsDir override and blocks an escaping override", async () => {
    const root = tmpProject("trailstep-validation-artifacts-");
    await writeContract(root);
    await writeAt(root, "drive.cjs", WRITE_ARTIFACT_SCRIPT);
    await writeJson(root, ".mountain/validation.json", {
      schemaVersion: 1,
      surfaces: {
        cli: {
          kind: "cli",
          cwd: ".",
          drive: [{ id: "play", command: [node, "drive.cjs"] }],
          artifacts: { expect: [{ kind: "dom", glob: "*.html", required: true }] },
        },
      },
    });
    const override = "custom-artifacts";
    const result = await runValidation(
      root,
      { tier: "surface", artifactsDir: override },
      "validation-artifacts-override",
    );
    expect(result.output.status).toBe("completed");
    expect(result.output.artifacts).toHaveLength(1);
    expect(result.output.artifacts[0]?.path).toContain(`/${override}/`);
    expect(existsSync(result.output.artifacts[0]?.path ?? "")).toBe(true);

    const escaped = await runValidation(
      root,
      { tier: "surface", artifactsDir: "../escape" },
      "validation-artifacts-escape",
    );
    expect(escaped.output.status).toBe("blocked");
    expect(escaped.output.checks).toEqual([]);
    expect(escaped.output.findings[0]?.summary).toContain("validation_artifacts_dir_outside_tmp");
  });

  it("blocks an artifactsDir symlink that escapes the run tmp directory", async () => {
    const tmpDir = tmpProject("trailstep-validation-symlink-tmp-");
    const outside = tmpProject("trailstep-validation-symlink-outside-");
    await symlink(outside, join(tmpDir, "escape-link"));
    const input = normalizeValidationInput(
      { tier: "focused", artifactsDir: "escape-link" },
      tmpDir,
    );
    expect(input.ok).toBe(true);
    if (!input.ok) return;
    const plan = await buildValidationPlan({
      input,
      contracts: validationContractsState({ focusedTests: 'node -e "process.exit(0)"' }),
      tmpDir,
      fallbackCwd: tmpDir,
    });
    expect(
      plan.blockers.some((finding) =>
        finding.summary.includes("validation_artifacts_dir_outside_tmp"),
      ),
    ).toBe(true);
  });

  it("blocks when the plan requires surface execution but the surface contract is missing", async () => {
    const target = tmpProject("trailstep-validation-missing-surface-contract-");
    const result = await executeValidationPlan({
      plan: {
        targetCwd: target,
        tier: "surface",
        scratchDir: tmpProject("trailstep-validation-missing-surface-scratch-"),
        artifactsDir: undefined,
        verificationKeys: [],
        runSurface: true,
        timeoutMs: undefined,
        blockers: [],
      },
      verification: { schemaVersion: 1, source: "file", commands: {} },
      surfaceContract: undefined,
    });
    expect(
      result.findings.some((finding) =>
        finding.summary.includes("validation_surface_contract_missing"),
      ),
    ).toBe(true);
    expect(result.checks).toEqual([]);
  });

  it("blocks failed surface checks instead of claiming success", async () => {
    const root = tmpProject("trailstep-validation-surface-fail-");
    await writeContract(root);
    await writeJson(root, ".mountain/validation.json", {
      schemaVersion: 1,
      surfaces: {
        cli: {
          kind: "cli",
          cwd: ".",
          drive: [
            {
              id: "boom",
              command: [node, "-e", "process.exit(4)"],
              expect: { exitCode: 0 },
            },
          ],
        },
      },
    });
    const result = await runValidation(root, { tier: "surface" }, "validation-surface-fail-run");
    expect(result.output.status).toBe("blocked");
    expect(result.output.checks[0]?.passed).toBe(false);
    expect(result.output.findings[0]?.summary).toContain('drive "boom" failed');
  });

  it("replays corrupt persisted projects-contracts state as a typed blocking failure without re-reading .mountain", async () => {
    const cwd = tmpProject("trailstep-validation-replay-corrupt-");
    await writeContract(cwd);
    const failed = await failValidationRunAtCompletedStep({
      cwd,
      input: { tier: "focused" },
      completedStepId: "load-project-contracts",
      runName: "validation-replay-corrupt-run",
    });
    const persisted = failed.state["validation.contracts"] as {
      snapshot: Record<string, unknown>;
    };
    persisted.snapshot.surface = {
      ok: true,
      present: true,
      contract: { schemaVersion: 1, surfaces: {} },
    };
    await restoreFailedRunState({ cwd, runDir: failed.runDir, state: failed.state });

    const resumed = await runWorkflow({
      workflow: validation,
      resume: { runDir: failed.runDir },
      cwd,
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(resumed.failure.message);
    }
    expect(resumed.output.status).toBe("blocked");
    expect(resumed.output.checks).toEqual([]);
    const summaries = resumed.output.findings.map((finding) => finding.summary).join("\n");
    expect(summaries).toContain("project_contracts_state_invalid");
    expect(summaries).toContain("validation.contracts");
    expect(summaries).toContain("empty_object");
    expect(summaries).not.toContain("malformed_json");
  });

  it("replays missing persisted projects-contracts state as a typed blocking failure without re-reading .mountain", async () => {
    const cwd = tmpProject("trailstep-validation-replay-missing-");
    await writeContract(cwd);
    const failed = await failValidationRunAtCompletedStep({
      cwd,
      input: { tier: "focused" },
      completedStepId: "load-project-contracts",
      runName: "validation-replay-missing-run",
    });
    delete failed.state["validation.contracts"];
    await restoreFailedRunState({ cwd, runDir: failed.runDir, state: failed.state });

    const resumed = await runWorkflow({
      workflow: validation,
      resume: { runDir: failed.runDir },
      cwd,
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(resumed.failure.message);
    }
    expect(resumed.output.status).toBe("blocked");
    expect(resumed.output.checks).toEqual([]);
    const summaries = resumed.output.findings.map((finding) => finding.summary).join("\n");
    expect(summaries).toContain("project_contracts_state_missing");
    expect(summaries).toContain("validation.contracts");
    expect(summaries).not.toContain("project_contracts_state_invalid");
  });

  it("blocks a replayed run whose persisted plan needs surface execution when the contract state is missing", async () => {
    const cwd = tmpProject("trailstep-validation-replay-run-surface-");
    await writeContract(cwd);
    await writeAt(cwd, "drive.cjs", WRITE_ARTIFACT_SCRIPT);
    await writeJson(cwd, ".mountain/validation.json", {
      schemaVersion: 1,
      surfaces: {
        cli: {
          kind: "cli",
          cwd: ".",
          drive: [{ id: "play", command: [node, "drive.cjs"] }],
          artifacts: { expect: [{ kind: "dom", glob: "*.html", required: true }] },
        },
      },
    });
    const failed = await failValidationRunAtCompletedStep({
      cwd,
      input: { tier: "surface" },
      completedStepId: "plan-validation",
      runName: "validation-replay-run-surface-run",
    });
    expect(failed.state["validation.plan"]).toMatchObject({ runSurface: true });
    delete failed.state["validation.contracts"];
    await restoreFailedRunState({ cwd, runDir: failed.runDir, state: failed.state });

    const resumed = await runWorkflow({
      workflow: validation,
      resume: { runDir: failed.runDir },
      cwd,
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(resumed.failure.message);
    }
    expect(resumed.output.status).toBe("blocked");
    expect(resumed.output.checks).toEqual([]);
    expect(resumed.output.commands).toEqual([]);
    const summaries = resumed.output.findings.map((finding) => finding.summary).join("\n");
    expect(summaries).toContain("project_contracts_state_missing");
    expect(summaries).toContain("validation.contracts");
    expect(summaries).not.toContain("validation_surface_contract_missing");
  });

  it("replays corrupt or missing persisted input and plan as typed blocked output without re-reading .mountain", async () => {
    type StateEdit = (state: Record<string, unknown>, cwd: string) => void;
    const scenarios: Array<{
      readonly label: string;
      readonly expectedKey: string;
      readonly expectedCode: string;
      readonly edit: StateEdit;
    }> = [
      {
        label: "input-corrupt",
        expectedKey: "validation.input",
        expectedCode: "validation_replay_state_invalid",
        edit: (state) => {
          state["validation.input"] = {
            ok: true,
            input: { targetCwd: "/tmp", tier: "bogus" },
          };
        },
      },
      {
        label: "input-missing",
        expectedKey: "validation.input",
        expectedCode: "validation_replay_state_missing",
        edit: (state) => {
          delete state["validation.input"];
        },
      },
      {
        label: "plan-corrupt",
        expectedKey: "validation.plan",
        expectedCode: "validation_replay_state_invalid",
        edit: (state) => {
          const plan = state["validation.plan"];
          if (typeof plan !== "object" || plan === null || Array.isArray(plan)) {
            throw new Error("persisted plan fixture missing");
          }
          (plan as Record<string, unknown>).blockers = "not-an-array";
        },
      },
      {
        label: "plan-missing",
        expectedKey: "validation.plan",
        expectedCode: "validation_replay_state_missing",
        edit: (state) => {
          delete state["validation.plan"];
        },
      },
    ];

    for (const scenario of scenarios) {
      const cwd = tmpProject(`trailstep-validation-replay-${scenario.label}-`);
      await writeContract(cwd);
      const failed = await failValidationRunAtCompletedStep({
        cwd,
        input: { tier: "focused" },
        completedStepId: "plan-validation",
        runName: `validation-replay-${scenario.label}`,
      });
      scenario.edit(failed.state, cwd);
      await restoreFailedRunState({ cwd, runDir: failed.runDir, state: failed.state });

      const resumed = await runWorkflow({
        workflow: validation,
        resume: { runDir: failed.runDir },
        cwd,
      });
      expect(resumed.status, scenario.label).toBe("success");
      if (resumed.status !== "success") continue;
      expect(resumed.output.status, scenario.label).toBe("blocked");
      expect(resumed.output.checks, scenario.label).toEqual([]);
      const summaries = resumed.output.findings.map((finding) => finding.summary).join("\n");
      expect(summaries, scenario.label).toContain(scenario.expectedKey);
      expect(summaries, scenario.label).toContain(scenario.expectedCode);
    }
  });

  it("replays corrupt or missing persisted result as typed blocked output for non-runner provenance and malformed arrays", async () => {
    type StateEdit = (state: Record<string, unknown>) => void;
    const scenarios: Array<{
      readonly label: string;
      readonly expectedCode: string;
      readonly edit: StateEdit;
    }> = [
      {
        label: "result-non-runner-provenance",
        expectedCode: "validation_replay_state_invalid",
        edit: (state) => {
          const result = state["validation.result"];
          if (typeof result !== "object" || result === null || Array.isArray(result)) {
            throw new Error("persisted result fixture missing");
          }
          (result as Record<string, unknown>).checks = [
            { command: 'node -e "process.exit(0)"', passed: true, provenance: "cell" },
          ];
        },
      },
      {
        label: "result-malformed-checks",
        expectedCode: "validation_replay_state_invalid",
        edit: (state) => {
          const result = state["validation.result"];
          if (typeof result !== "object" || result === null || Array.isArray(result)) {
            throw new Error("persisted result fixture missing");
          }
          (result as Record<string, unknown>).checks = [
            { command: "node -e ok", passed: "yes", provenance: "runner", extra: true },
          ];
        },
      },
      {
        label: "result-malformed-findings",
        expectedCode: "validation_replay_state_invalid",
        edit: (state) => {
          const result = state["validation.result"];
          if (typeof result !== "object" || result === null || Array.isArray(result)) {
            throw new Error("persisted result fixture missing");
          }
          (result as Record<string, unknown>).findings = [
            { severity: "blocking", summary: "bad finding", extra: true },
          ];
        },
      },
      {
        label: "result-missing-arrays",
        expectedCode: "validation_replay_state_invalid",
        edit: (state) => {
          const result = state["validation.result"];
          if (typeof result !== "object" || result === null || Array.isArray(result)) {
            throw new Error("persisted result fixture missing");
          }
          delete (result as Record<string, unknown>).checks;
        },
      },
      {
        label: "result-missing",
        expectedCode: "validation_replay_state_missing",
        edit: (state) => {
          delete state["validation.result"];
        },
      },
    ];

    for (const scenario of scenarios) {
      const cwd = tmpProject(`trailstep-validation-replay-${scenario.label}-`);
      await writeContract(cwd);
      const failed = await failValidationRunAtCompletedStep({
        cwd,
        input: { tier: "focused" },
        completedStepId: "run-validation",
        runName: `validation-replay-${scenario.label}`,
      });
      scenario.edit(failed.state);
      await restoreFailedRunState({ cwd, runDir: failed.runDir, state: failed.state });

      const resumed = await runWorkflow({
        workflow: validation,
        resume: { runDir: failed.runDir },
        cwd,
      });
      expect(resumed.status, scenario.label).toBe("success");
      if (resumed.status !== "success") continue;
      expect(resumed.output.status, scenario.label).toBe("blocked");
      expect(resumed.output.checks, scenario.label).toEqual([]);
      const summaries = resumed.output.findings.map((finding) => finding.summary).join("\n");
      expect(summaries, scenario.label).toContain("validation.result");
      expect(summaries, scenario.label).toContain(scenario.expectedCode);
    }
  });
});
