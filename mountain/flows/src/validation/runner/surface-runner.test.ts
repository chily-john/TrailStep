import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpProject } from "@trailstep/trailtest";

import { describe, expect, it } from "vitest";

import type { SurfaceContractDocument } from "../../shared/project-context/surface-contract/surface-contract.js";
import {
  type ResolvedSurfaceValidationLimits,
  type RunSurfacePlanOptions,
  resolveValidationLimits,
  runSurfacePlan,
  type SurfaceArtifact,
  type SurfaceArtifactNotification,
  type SurfaceArtifactNotifier,
  type SurfaceCheck,
  type SurfaceCommandRecord,
  type SurfaceFinding,
  type SurfacePhase,
  type SurfacePlanResult,
  type SurfaceValidationLimits,
  VALIDATION_LIMITS,
} from "./runner.js";

const node = process.execPath;

const SERVER_SCRIPT = `
const http = require("node:http");
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const port = Number(process.env.PORT);
if (process.env.SERVER_PID_FILE) writeFileSync(process.env.SERVER_PID_FILE, String(process.pid));
if (process.env.CHILD_PID_FILE) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(process.env.CHILD_PID_FILE, String(child.pid));
}
const server = http.createServer((_req, res) => {
  res.statusCode = 200;
  res.end("ok");
});
server.listen(port, "127.0.0.1", () => console.log("LISTENING", port));
`;

const DRIVE_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
async function main() {
  const response = await fetch("http://127.0.0.1:" + process.env.PORT + "/");
  if (response.status !== 200) process.exit(2);
  fs.writeFileSync(path.join(process.env.ARTIFACTS_DIR, "page.html"), "<html>ok</html>");
  fs.writeFileSync(path.join(process.env.ARTIFACTS_DIR, "shot.png"), Buffer.from([137, 80, 78, 71]));
  console.log("DRIVE_OK");
}
main().catch((error) => { console.error(error); process.exit(1); });
`;

const SIM_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const size = Number(args[args.length - 1]);
const seedIndex = args.indexOf("--seed");
const seed = seedIndex >= 0 ? Number(args[seedIndex + 1]) : 0;
let sum = 0;
for (let index = 0; index < size; index += 1) sum += index;
const output = process.env.SURFACE_METRICS_PATH;
if (output) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify({ size, seed, sum }));
}
console.log("SIMULATED", size);
`;

const SIM_FAIL_SCRIPT = `
const size = Number(process.argv[process.argv.length - 1]);
if (size > 50) {
  console.error("boom at", size);
  process.exit(3);
}
console.log("ok", size);
`;

async function writeProjectFile(
  root: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const target = join(root, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

async function writeFixtureProject(): Promise<string> {
  const root = tmpProject("trailstep-surface-project-");
  await writeProjectFile(root, "server.cjs", SERVER_SCRIPT);
  await writeProjectFile(root, "drive.cjs", DRIVE_SCRIPT);
  await writeProjectFile(root, "sim.cjs", SIM_SCRIPT);
  await writeProjectFile(root, "sim-fail.cjs", SIM_FAIL_SCRIPT);
  return root;
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitForPidGone(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processExists(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return !processExists(pid);
}

async function listDirsNamed(root: string, name: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = join(directory, entry.name);
      if (entry.name === name) found.push(full);
      await walk(full);
    }
  }
  await walk(root);
  return found;
}

describe("validation public surface", () => {
  it("exports runSurfacePlan and bounded limits from the front door", () => {
    expect(runSurfacePlan).toBeTypeOf("function");
    expect(VALIDATION_LIMITS.outputExcerptLimit).toBe(4_096);
    const resolved: ResolvedSurfaceValidationLimits = resolveValidationLimits({
      maxChecks: 1,
      maxFindings: 1,
      outputExcerptLimit: 10,
    });
    expect(resolved.maxChecks).toBe(1);
    expect(resolved.outputExcerptLimit).toBe(10);
    const typeSurface = () => {
      const options = null as unknown as RunSurfacePlanOptions;
      const result = null as unknown as SurfacePlanResult;
      const check = null as unknown as SurfaceCheck;
      const finding = null as unknown as SurfaceFinding;
      const artifact = null as unknown as SurfaceArtifact;
      const record = null as unknown as SurfaceCommandRecord;
      const phase = null as unknown as SurfacePhase;
      const notification = null as unknown as SurfaceArtifactNotification;
      const notifier = null as unknown as SurfaceArtifactNotifier;
      const limits = null as unknown as SurfaceValidationLimits;
      return [
        options,
        result,
        check,
        finding,
        artifact,
        record,
        phase,
        notification,
        notifier,
        limits,
      ];
    };
    expect(typeSurface()).toHaveLength(10);
  });
});

describe("runSurfacePlan", () => {
  it("launches, waits for readiness, drives, simulates ascending and scans artifacts", async () => {
    const projectRoot = await writeFixtureProject();
    const scratchDir = tmpProject("trailstep-surface-scratch-");
    const pidDir = tmpProject("trailstep-surface-pids-");
    const serverPidFile = join(pidDir, "server.pid");
    const childPidFile = join(pidDir, "child.pid");
    const notified: { name: string; path: string; mediaType?: string }[] = [];
    const contract: SurfaceContractDocument = {
      schemaVersion: 1,
      surfaces: {
        web: {
          kind: "web",
          cwd: ".",
          launch: {
            command: [node, "server.cjs"],
            env: { SERVER_PID_FILE: serverPidFile, CHILD_PID_FILE: childPidFile },
          },
          readiness: { kind: "http", url: "http://127.0.0.1:{{port}}/", timeoutMs: 5_000 },
          drive: [
            {
              id: "play",
              command: [node, "drive.cjs"],
              timeoutMs: 5_000,
              expect: { exitCode: 0, stdoutPattern: "DRIVE_OK" },
            },
          ],
          simulations: [
            {
              id: "bots",
              command: [node, "sim.cjs"],
              sizes: [100_000, 10],
              seedFlag: "--seed",
              seed: 1234,
              metricsPath: "{{artifacts}}/metrics.json",
              timeoutMs: 10_000,
            },
          ],
          artifacts: {
            dir: "{{artifacts}}",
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
    };

    const result = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract,
      notifyArtifact: (name, artifact) => {
        notified.push({ name, ...artifact });
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.checks.map((item) => item.passed)).toEqual([true, true, true, true]);
    expect(result.checks.every((item) => item.provenance === "runner")).toBe(true);

    const simulationCommands = result.commands.filter((item) => item.phase === "simulation");
    expect(simulationCommands.map((item) => item.size)).toEqual([10, 100_000]);
    expect(simulationCommands[0]?.argv.slice(-3)).toEqual(["--seed", "1234", "10"]);
    expect(simulationCommands[1]?.argv.slice(-3)).toEqual(["--seed", "1234", "100000"]);
    expect(simulationCommands[0]?.command).toContain("--seed 1234 10");
    expect(simulationCommands[0]?.seed).toBe(1234);
    expect(result.checks[2]?.command).toContain("--seed 1234 10");

    const metricsArtifact = result.artifacts.find((artifact) =>
      artifact.path.endsWith("metrics.json"),
    );
    expect(metricsArtifact?.mediaType).toBe("application/json");
    expect(metricsArtifact).toBeDefined();
    const metrics = JSON.parse(await readFile(metricsArtifact?.path ?? "", "utf8")) as {
      size: number;
      seed: number;
      sum: number;
    };
    expect(metrics).toEqual({ size: 100_000, seed: 1234, sum: 4_999_950_000 });
    expect(result.artifacts.some((artifact) => artifact.mediaType === "image/png")).toBe(true);
    expect(result.artifacts.some((artifact) => artifact.mediaType === "text/html")).toBe(true);
    expect(notified.map((item) => item.name)).toEqual(result.artifacts.map((item) => item.name));
    expect(notified.every((item) => item.mediaType !== undefined)).toBe(true);

    const serverPid = Number(await readFile(serverPidFile, "utf8"));
    const childPid = Number(await readFile(childPidFile, "utf8"));
    expect(await waitForPidGone(serverPid)).toBe(true);
    expect(await waitForPidGone(childPid)).toBe(true);

    expect(await listDirsNamed(scratchDir, "tmp")).toEqual([]);
    const ports = result.commands
      .filter((item) => item.phase === "launch")
      .map((item) => item.command);
    expect(ports).toHaveLength(1);
  });

  it("reports a missing required artifact and ignores optional ones", async () => {
    const projectRoot = await writeFixtureProject();
    const scratchDir = tmpProject("trailstep-surface-missing-");
    const result = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            drive: [{ id: "noop", command: [node, "-e", "process.exit(0)"] }],
            artifacts: {
              expect: [
                { kind: "screenshot", glob: "missing.png", required: true },
                { kind: "log", glob: "optional.log", required: false },
              ],
            },
          },
        },
      },
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.severity).toBe("blocking");
    expect(result.findings[0]?.summary).toContain("missing.png");
    expect(result.findings[0]?.summary).not.toContain("optional.log");
    expect(await listDirsNamed(scratchDir, "tmp")).toEqual([]);
  });

  it("stops simulations when a drive scenario fails and reports the failing command", async () => {
    const projectRoot = await writeFixtureProject();
    const scratchDir = tmpProject("trailstep-surface-drive-fail-");
    const markerDir = tmpProject("trailstep-surface-marker-");
    const marker = join(markerDir, "sim-ran.txt");
    const result = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            drive: [
              {
                id: "play",
                command: [node, "-e", "console.log('NOPE')"],
                expect: { exitCode: 0, stdoutPattern: "DRIVE_OK" },
              },
            ],
            simulations: [
              {
                id: "bots",
                command: [
                  node,
                  "-e",
                  `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`,
                ],
                sizes: [10],
              },
            ],
          },
        },
      },
    });
    expect(existsSync(marker)).toBe(false);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.summary).toContain('drive "play" failed');
    expect(result.findings[0]?.requiredFix).toContain("Reproduce:");
    expect(result.commands.some((item) => item.phase === "simulation")).toBe(false);
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]?.passed).toBe(false);
  });

  it("stops simulation sizes at the first failure and reports seed, size and repro argv", async () => {
    const projectRoot = await writeFixtureProject();
    const scratchDir = tmpProject("trailstep-surface-sim-fail-");
    const result = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            simulations: [
              {
                id: "bots",
                command: [node, "sim-fail.cjs"],
                sizes: [10, 100, 1000],
                seedFlag: "--seed",
                seed: 7,
                timeoutMs: 5_000,
              },
            ],
          },
        },
      },
    });
    const simulationCommands = result.commands.filter((item) => item.phase === "simulation");
    expect(simulationCommands.map((item) => item.size)).toEqual([10, 100]);
    expect(simulationCommands[0]?.passed).toBe(true);
    expect(simulationCommands[1]?.passed).toBe(false);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.summary).toContain("size 100");
    expect(result.findings[0]?.summary).toContain("seed 7");
    expect(result.findings[0]?.requiredFix).toContain("--seed 7 100");
    expect(result.checks.map((item) => item.passed)).toEqual([true, false]);
    expect(result.checks[1]?.outputExcerpt).toContain("boom at 100");
  });

  it("supports tcp, stdout, file and exit readiness and bounds timeout failures", async () => {
    const projectRoot = await writeFixtureProject();
    const scratchDir = tmpProject("trailstep-surface-readiness-");
    const result = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: {
          tcp: {
            kind: "web",
            cwd: ".",
            launch: { command: [node, "server.cjs"] },
            readiness: { kind: "tcp", url: "127.0.0.1:{{port}}", timeoutMs: 3_000 },
          },
          stdout: {
            kind: "cli",
            cwd: ".",
            launch: {
              command: [node, "-e", "console.log('READY-ABC'); setInterval(() => {}, 1000)"],
            },
            readiness: { kind: "stdout", pattern: "READY-[A-Z]+", timeoutMs: 3_000 },
          },
          file: {
            kind: "cli",
            cwd: ".",
            launch: {
              command: [
                node,
                "-e",
                "require('node:fs').writeFileSync(process.env.ARTIFACTS_DIR + '/ready.flag', '1'); setInterval(() => {}, 1000)",
              ],
            },
            readiness: { kind: "file", url: "{{artifacts}}/ready.flag", timeoutMs: 3_000 },
          },
          exit: {
            kind: "cli",
            cwd: ".",
            launch: { command: [node, "-e", "process.exit(0)"] },
            readiness: { kind: "exit", timeoutMs: 3_000 },
          },
        },
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.checks).toHaveLength(4);
    expect(result.checks.every((item) => item.passed)).toBe(true);
    expect(await listDirsNamed(scratchDir, "tmp")).toEqual([]);

    const timeoutScratch = tmpProject("trailstep-surface-readiness-timeout-");
    const timedOut = await runSurfacePlan({
      projectRoot,
      scratchDir: timeoutScratch,
      contract: {
        schemaVersion: 1,
        surfaces: {
          slow: {
            kind: "cli",
            cwd: ".",
            launch: { command: [node, "-e", "setInterval(() => {}, 1000)"] },
            readiness: { kind: "http", url: "http://127.0.0.1:{{port}}/", timeoutMs: 250 },
          },
        },
      },
    });
    expect(timedOut.findings[0]?.summary).toContain("readiness failed");
    expect(timedOut.findings[0]?.summary).toContain("timed out");
    expect(timedOut.checks[0]?.passed).toBe(false);
  });

  it("gives two concurrent surfaces distinct ports and artifact directories", async () => {
    const projectRoot = await writeFixtureProject();
    await writeProjectFile(
      projectRoot,
      "port-server.cjs",
      `
const http = require("node:http");
const fs = require("node:fs");
const port = Number(process.env.PORT);
fs.writeFileSync(process.env.ARTIFACTS_DIR + "/port.txt", String(port));
const server = http.createServer((_req, res) => res.end("ok"));
server.listen(port, "127.0.0.1");
`,
    );
    const scratchDir = tmpProject("trailstep-surface-concurrent-");
    const surface = {
      kind: "web" as const,
      cwd: ".",
      launch: { command: [node, "port-server.cjs"] },
      readiness: { kind: "http" as const, url: "http://127.0.0.1:{{port}}/", timeoutMs: 3_000 },
      artifacts: {
        expect: [{ kind: "log" as const, glob: "port.txt", required: true }],
      },
      timeoutMs: 5_000,
    };
    const result = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: { alpha: surface, beta: surface },
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.artifacts).toHaveLength(2);
    const paths = result.artifacts.map((artifact) => artifact.path);
    expect(new Set(paths).size).toBe(2);
    expect(dirname(paths[0] ?? "")).not.toBe(dirname(paths[1] ?? ""));
    const ports = await Promise.all(paths.map((path) => readFile(path, "utf8")));
    expect(new Set(ports).size).toBe(2);
    expect(ports.every((port) => Number(port) > 0)).toBe(true);
    expect(await listDirsNamed(scratchDir, "tmp")).toEqual([]);
  });

  it("removes owned temp dirs and leaves no validation dir when no artifacts are kept", async () => {
    const projectRoot = await writeFixtureProject();
    const scratchDir = tmpProject("trailstep-surface-cleanup-");
    const result = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            drive: [{ id: "noop", command: [node, "-e", "process.exit(0)"] }],
          },
        },
      },
    });
    expect(result.checks.every((item) => item.passed)).toBe(true);
    expect(await readdir(scratchDir)).not.toContain("validation");
  });

  it("matches drive stdoutPattern and stdout readiness against stdout only, never stderr", async () => {
    const projectRoot = await writeFixtureProject();
    const driveScratch = tmpProject("trailstep-surface-stderr-drive-");
    const driveResult = await runSurfacePlan({
      projectRoot,
      scratchDir: driveScratch,
      contract: {
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            drive: [
              {
                id: "stderr-only",
                command: [node, "-e", "console.error('DRIVE_OK')"],
                expect: { exitCode: 0, stdoutPattern: "DRIVE_OK" },
              },
            ],
          },
        },
      },
    });
    expect(driveResult.checks).toHaveLength(1);
    expect(driveResult.checks[0]?.passed).toBe(false);
    expect(driveResult.commands[0]?.passed).toBe(false);
    expect(driveResult.commands[0]?.reason).toContain("stdout did not match");
    expect(driveResult.findings[0]?.summary).toContain('drive "stderr-only" failed');
    expect(await listDirsNamed(driveScratch, "tmp")).toEqual([]);

    const readinessScratch = tmpProject("trailstep-surface-stderr-readiness-");
    const readinessResult = await runSurfacePlan({
      projectRoot,
      scratchDir: readinessScratch,
      contract: {
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            launch: {
              command: [node, "-e", "console.error('READY-STDERR'); setInterval(() => {}, 1000)"],
            },
            readiness: { kind: "stdout", pattern: "READY-STDERR", timeoutMs: 300 },
          },
        },
      },
    });
    expect(readinessResult.checks).toHaveLength(1);
    expect(readinessResult.checks[0]?.passed).toBe(false);
    expect(readinessResult.findings[0]?.summary).toContain("readiness failed");
    expect(readinessResult.findings[0]?.summary).toContain("timed out");
    expect(await listDirsNamed(readinessScratch, "tmp")).toEqual([]);
  });

  it("cleans owned temp dirs when artifact notification throws and settles sibling surfaces", async () => {
    const projectRoot = await writeFixtureProject();
    const scratchDir = tmpProject("trailstep-surface-notify-throw-");
    const markerDir = tmpProject("trailstep-surface-notify-marker-");
    const marker = join(markerDir, "slow-done.txt");
    const slowScript = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(marker)}, "done"), 300);`;
    const error: unknown = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: {
          fast: {
            kind: "cli",
            cwd: ".",
            drive: [
              {
                id: "artifact",
                command: [
                  node,
                  "-e",
                  "require('node:fs').writeFileSync(process.env.ARTIFACTS_DIR + '/page.html', 'ok')",
                ],
              },
            ],
            artifacts: {
              expect: [{ kind: "dom", glob: "*.html", required: true }],
            },
          },
          slow: {
            kind: "cli",
            cwd: ".",
            drive: [{ id: "wait", command: [node, "-e", slowScript] }],
          },
        },
      },
      notifyArtifact: (name) => {
        if (name.startsWith("fast:")) {
          throw new Error("notify boom");
        }
      },
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("notify boom");
    expect(existsSync(marker)).toBe(true);
    expect(await listDirsNamed(scratchDir, "tmp")).toEqual([]);
  });

  it("cleans owned temp dirs when artifact scan throws", async () => {
    const projectRoot = await writeFixtureProject();
    const scratchDir = tmpProject("trailstep-surface-scan-throw-");
    const throwingExpectation = {
      kind: "log" as const,
      required: true,
      get glob(): string {
        throw new Error("scan boom");
      },
    };
    const error: unknown = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            drive: [{ id: "noop", command: [node, "-e", "process.exit(0)"] }],
            artifacts: { expect: [throwingExpectation] },
          },
        },
      },
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("scan boom");
    expect(await listDirsNamed(scratchDir, "tmp")).toEqual([]);
  });

  it("fails closed when artifacts.dir is a symlink escaping the allowed roots", async () => {
    const projectRoot = await writeFixtureProject();
    const outside = tmpProject("trailstep-surface-outside-");
    await writeProjectFile(outside, "outside.html", "<html>outside</html>");
    await symlink(outside, join(projectRoot, "escape-link"));
    const scratchDir = tmpProject("trailstep-surface-symlink-");
    const result = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            drive: [{ id: "noop", command: [node, "-e", "process.exit(0)"] }],
            artifacts: {
              dir: "escape-link",
              expect: [{ kind: "dom", glob: "*.html", required: true }],
            },
          },
        },
      },
    });
    expect(
      result.findings.some((item) => item.summary.includes("artifacts.dir resolves outside")),
    ).toBe(true);
    expect(result.commands).toEqual([]);
    expect(result.artifacts).toEqual([]);
    expect(await listDirsNamed(scratchDir, "tmp")).toEqual([]);
  });

  it("removes owned temp dirs when artifact notification never resolves", async () => {
    const projectRoot = await writeFixtureProject();
    const scratchDir = tmpProject("trailstep-surface-notify-hang-");
    const error: unknown = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: {
          cli: {
            kind: "cli",
            cwd: ".",
            drive: [
              {
                id: "artifact",
                command: [
                  node,
                  "-e",
                  "require('node:fs').writeFileSync(process.env.ARTIFACTS_DIR + '/page.html', 'ok')",
                ],
              },
            ],
            artifacts: {
              expect: [{ kind: "dom", glob: "*.html", required: true }],
            },
          },
        },
      },
      notifyArtifact: () => new Promise<void>(() => {}),
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("artifact notification timed out");
    expect(await listDirsNamed(scratchDir, "tmp")).toEqual([]);
  });

  it("fails closed for out-of-root paths in a contract that bypassed schema validation", async () => {
    const projectRoot = await writeFixtureProject();
    const scratchDir = tmpProject("trailstep-surface-paths-");
    const result = await runSurfacePlan({
      projectRoot,
      scratchDir,
      contract: {
        schemaVersion: 1,
        surfaces: {
          artifacts: {
            kind: "cli",
            cwd: ".",
            drive: [{ id: "noop", command: [node, "-e", "process.exit(0)"] }],
            artifacts: {
              dir: "../escape",
              expect: [{ kind: "log", glob: "*", required: false }],
            },
          },
          metrics: {
            kind: "cli",
            cwd: ".",
            simulations: [
              {
                id: "sim",
                command: [node, "-e", "process.exit(0)"],
                sizes: [1],
                metricsPath: "../escape.json",
              },
            ],
          },
          file: {
            kind: "cli",
            cwd: ".",
            launch: { command: [node, "-e", "setInterval(() => {}, 1000)"] },
            readiness: { kind: "file", url: "../escape.flag", timeoutMs: 1_000 },
          },
        },
      },
    });
    expect(
      result.findings.some((item) => item.summary.includes("artifacts.dir resolves outside")),
    ).toBe(true);
    expect(
      result.findings.some((item) => item.summary.includes("metricsPath resolves outside")),
    ).toBe(true);
    expect(
      result.findings.some((item) => item.summary.includes("file readiness path resolves outside")),
    ).toBe(true);
    expect(result.commands.some((item) => item.phase === "simulation")).toBe(false);
    expect(await listDirsNamed(scratchDir, "tmp")).toEqual([]);
  });
});
