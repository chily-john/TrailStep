import { access, mkdir, mkdtemp, readdir, rm, rmdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { type ManagedCommandResult, startManagedProcess } from "@trailstep/authoring";
import {
  formatArgv,
  type SurfaceDefinition,
} from "../../shared/project-context/surface-contract/surface-contract.js";
import { inferMediaType, scanSurfaceArtifacts } from "./artifacts.js";
import {
  CLEANUP_TIMEOUT_MS,
  clipOutput,
  executeSurfaceCommand,
  isPathWithin,
  resolveContainedPathReal,
  substituteArgv,
  substitutePlaceholders,
  withCleanupTimeout,
} from "./command-executor.js";
import {
  type ResolvedSurfaceValidationLimits,
  resolveValidationLimits,
  VALIDATION_LIMITS,
} from "./limits.js";
import { allocateLoopbackPort, patternMatches, waitForReadiness } from "./readiness.js";
import type {
  RunSurfacePlanOptions,
  SurfaceArtifact,
  SurfaceCheck,
  SurfaceCommandRecord,
  SurfaceFinding,
  SurfacePlanResult,
} from "./validation.types.js";

type MutableCommandRecord = {
  -readonly [K in keyof SurfaceCommandRecord]: SurfaceCommandRecord[K];
};

interface SurfaceResult {
  readonly checks: SurfaceCheck[];
  readonly findings: SurfaceFinding[];
  readonly commands: SurfaceCommandRecord[];
  readonly artifacts: SurfaceArtifact[];
}

function clipText(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function finding(summary: string, requiredFix?: string): SurfaceFinding {
  return {
    severity: "blocking",
    summary: clipText(summary, VALIDATION_LIMITS.findingSummaryMaxLength),
    ...(requiredFix === undefined
      ? {}
      : { requiredFix: clipText(requiredFix, VALIDATION_LIMITS.findingRequiredFixMaxLength) }),
  };
}

function check(command: string, passed: boolean, output: string, limit: number): SurfaceCheck {
  const excerpt = clipOutput(output, limit);
  return {
    command: clipText(command, VALIDATION_LIMITS.checkCommandMaxLength),
    passed,
    provenance: "runner",
    ...(excerpt.length > 0 ? { outputExcerpt: excerpt } : {}),
  };
}

function buildInjectedEnv(options: {
  readonly port: number | undefined;
  readonly artifactsDir: string;
  readonly tempDir: string;
  readonly extra?: Readonly<Record<string, string>>;
}): Record<string, string> {
  return {
    ...(options.extra ?? {}),
    ARTIFACTS_DIR: options.artifactsDir,
    ...(options.port === undefined
      ? {}
      : { PORT: String(options.port), SURFACE_PORT: String(options.port) }),
    TMPDIR: options.tempDir,
    TEMP: options.tempDir,
    TMP: options.tempDir,
  };
}

function simulationArgv(
  simulation: NonNullable<SurfaceDefinition["simulations"]>[number],
  size: number,
  vars: { readonly port: string; readonly artifacts: string },
): string[] {
  const argv = substituteArgv(simulation.command, vars);
  if (simulation.seedFlag !== undefined && simulation.seed !== undefined) {
    argv.push(simulation.seedFlag, String(simulation.seed));
  }
  argv.push(String(size));
  return argv;
}

async function runSurface(options: {
  readonly surfaceId: string;
  readonly surface: SurfaceDefinition;
  readonly projectRoot: string;
  readonly scratchDir: string;
  readonly validationBase: string;
  readonly limits: ResolvedSurfaceValidationLimits;
  readonly notifyArtifact?: RunSurfacePlanOptions["notifyArtifact"];
}): Promise<SurfaceResult> {
  const { surfaceId, surface, projectRoot, limits } = options;
  const checks: SurfaceCheck[] = [];
  const findings: SurfaceFinding[] = [];
  const commands: MutableCommandRecord[] = [];
  const artifacts: SurfaceArtifact[] = [];
  const projectRootResolved = resolve(projectRoot);
  const cwd = resolve(projectRootResolved, surface.cwd);
  const surfaceTimeout = surface.timeoutMs ?? limits.defaultTimeoutMs;
  const port = surface.launch === undefined ? undefined : await allocateLoopbackPort();
  await mkdir(options.validationBase, { recursive: true });
  const surfaceRoot = await mkdtemp(join(options.validationBase, `${surfaceId}-`));
  const artifactsDir = join(surfaceRoot, "artifacts");
  const tempDir = join(surfaceRoot, "tmp");
  await mkdir(artifactsDir, { recursive: true });
  await mkdir(tempDir, { recursive: true });
  const allowedRoots = [projectRootResolved, artifactsDir, tempDir];
  const vars = { port: port === undefined ? "" : String(port), artifacts: artifactsDir };
  let handle: ReturnType<typeof startManagedProcess> | undefined;
  let launchPassed = false;
  let launchRecord: MutableCommandRecord | undefined;
  let stopSurface = false;
  let artifactScanDir: string | undefined = artifactsDir;
  let failure: unknown;
  const metricArtifacts: { readonly name: string; readonly path: string }[] = [];

  try {
    if (!isPathWithin(projectRootResolved, cwd)) {
      findings.push(finding(`Surface "${surfaceId}" cwd resolves outside the project root.`));
      checks.push(check(`cwd ${surface.cwd}`, false, "", limits.outputExcerptLimit));
      stopSurface = true;
    }
    if (surface.artifacts?.dir !== undefined) {
      const resolvedDir = await resolveContainedPathReal(
        cwd,
        substitutePlaceholders(surface.artifacts.dir, vars),
        allowedRoots,
      );
      if (resolvedDir === undefined) {
        findings.push(
          finding(
            `Surface "${surfaceId}" artifacts.dir resolves outside the project and scratch artifacts directories.`,
          ),
        );
        checks.push(
          check(`artifacts.dir ${surface.artifacts.dir}`, false, "", limits.outputExcerptLimit),
        );
        artifactScanDir = undefined;
        stopSurface = true;
      } else {
        artifactScanDir = resolvedDir;
      }
    }

    if (!stopSurface && surface.launch !== undefined) {
      const argv = substituteArgv(surface.launch.command, vars);
      const launchEnv: Record<string, string> = {};
      for (const [key, value] of Object.entries(surface.launch.env ?? {})) {
        launchEnv[key] = substitutePlaceholders(value, vars);
      }
      const env = buildInjectedEnv({ port, artifactsDir, tempDir, extra: launchEnv });
      const command = formatArgv(argv);
      launchRecord = {
        surfaceId,
        phase: "launch",
        argv,
        command,
        cwd,
        exitCode: null,
        signal: null,
        timedOut: false,
        aborted: false,
        passed: false,
      };
      commands.push(launchRecord);
      try {
        handle = startManagedProcess({ argv, cwd, env, timeoutMs: surfaceTimeout });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        findings.push(finding(`Surface "${surfaceId}" failed to launch: ${message}`));
        checks.push(check(command, false, message, limits.outputExcerptLimit));
        stopSurface = true;
      }
      if (handle !== undefined && !stopSurface) {
        if (surface.readiness !== undefined) {
          const timeoutMs = surface.readiness.timeoutMs ?? surfaceTimeout;
          const outcome = await waitForReadiness({
            handle,
            readiness: surface.readiness,
            cwd,
            vars,
            timeoutMs,
            allowedRoots,
          });
          launchPassed = outcome.ready;
          if (!outcome.ready) {
            const output = handle.readOutput().output;
            findings.push(
              finding(
                `Surface "${surfaceId}" readiness failed: ${outcome.reason}.`,
                `Reproduce: ${command}`,
              ),
            );
            checks.push(
              check(command, false, `${output}\n${outcome.reason}`, limits.outputExcerptLimit),
            );
            stopSurface = true;
          } else {
            checks.push(
              check(command, true, handle.readOutput().output, limits.outputExcerptLimit),
            );
          }
        } else {
          launchPassed = true;
          checks.push(check(command, true, "", limits.outputExcerptLimit));
        }
      }
    }

    if (!stopSurface) {
      for (const scenario of surface.drive ?? []) {
        const argv = substituteArgv(scenario.command, vars);
        const command = formatArgv(argv);
        const result = await executeSurfaceCommand({
          argv,
          cwd,
          env: buildInjectedEnv({ port, artifactsDir, tempDir }),
          timeoutMs: scenario.timeoutMs ?? surfaceTimeout,
        });
        const expectedExit = scenario.expect?.exitCode ?? 0;
        const expectedPattern =
          scenario.expect?.stdoutPattern === undefined
            ? undefined
            : substitutePlaceholders(scenario.expect.stdoutPattern, vars);
        // Drive stdout expectations match result.stdout only; stderr never
        // satisfies a stdout pattern.
        const stdoutOk =
          expectedPattern === undefined || patternMatches(expectedPattern, result.stdout);
        const passed =
          result.spawnError === undefined &&
          !result.timedOut &&
          !result.aborted &&
          result.exitCode === expectedExit &&
          stdoutOk;
        let reason: string | undefined;
        if (!passed) {
          if (result.spawnError !== undefined) {
            reason = `spawn failed: ${result.spawnError}`;
          } else if (result.timedOut) {
            reason = "timed out";
          } else if (result.aborted) {
            reason = "aborted";
          } else if (result.exitCode !== expectedExit) {
            reason = `exit ${String(result.exitCode)} (expected ${expectedExit})`;
          } else {
            reason = `stdout did not match /${expectedPattern ?? ""}/`;
          }
        }
        const outputExcerpt = clipOutput(result.output, limits.outputExcerptLimit);
        commands.push({
          surfaceId,
          phase: "drive",
          id: scenario.id,
          argv,
          command,
          cwd,
          exitCode: result.exitCode,
          signal: result.signal,
          timedOut: result.timedOut,
          aborted: result.aborted,
          passed,
          ...(reason === undefined ? {} : { reason }),
          ...(outputExcerpt.length > 0 ? { outputExcerpt } : {}),
        });
        checks.push(check(command, passed, result.output, limits.outputExcerptLimit));
        if (!passed) {
          findings.push(
            finding(
              `Surface "${surfaceId}" drive "${scenario.id}" failed: ${reason ?? "expectation failed"}.`,
              `Reproduce: ${command}`,
            ),
          );
          stopSurface = true;
          break;
        }
      }
    }

    if (!stopSurface) {
      for (const simulation of surface.simulations ?? []) {
        const sizes = [...simulation.sizes].sort((left, right) => left - right);
        for (const size of sizes) {
          const argv = simulationArgv(simulation, size, vars);
          const command = formatArgv(argv);
          const rawMetricsPath =
            simulation.metricsPath === undefined
              ? undefined
              : substitutePlaceholders(simulation.metricsPath, vars);
          const metricsPath =
            rawMetricsPath === undefined
              ? undefined
              : await resolveContainedPathReal(cwd, rawMetricsPath, allowedRoots);
          if (rawMetricsPath !== undefined && metricsPath === undefined) {
            findings.push(
              finding(
                `Surface "${surfaceId}" simulation "${simulation.id}" metricsPath resolves outside the project and scratch artifacts directories.`,
              ),
            );
            checks.push(
              check(
                `metricsPath ${simulation.metricsPath ?? ""}`,
                false,
                "",
                limits.outputExcerptLimit,
              ),
            );
            stopSurface = true;
            break;
          }
          if (
            metricsPath !== undefined &&
            (isPathWithin(artifactsDir, metricsPath) || isPathWithin(tempDir, metricsPath))
          ) {
            await mkdir(dirname(metricsPath), { recursive: true });
          }
          const env = buildInjectedEnv({
            port,
            artifactsDir,
            tempDir,
            extra: {
              SURFACE_SIZE: String(size),
              ...(simulation.seed === undefined ? {} : { SURFACE_SEED: String(simulation.seed) }),
              ...(metricsPath === undefined ? {} : { SURFACE_METRICS_PATH: metricsPath }),
            },
          });
          const result = await executeSurfaceCommand({
            argv,
            cwd,
            env,
            timeoutMs: simulation.timeoutMs ?? surfaceTimeout,
          });
          const passed =
            result.spawnError === undefined &&
            !result.timedOut &&
            !result.aborted &&
            result.exitCode === 0;
          let reason: string | undefined;
          if (!passed) {
            if (result.spawnError !== undefined) {
              reason = `spawn failed: ${result.spawnError}`;
            } else if (result.timedOut) {
              reason = "timed out";
            } else if (result.aborted) {
              reason = "aborted";
            } else {
              reason = `exit ${String(result.exitCode)}`;
            }
          }
          const outputExcerpt = clipOutput(result.output, limits.outputExcerptLimit);
          commands.push({
            surfaceId,
            phase: "simulation",
            id: simulation.id,
            argv,
            command,
            cwd,
            exitCode: result.exitCode,
            signal: result.signal,
            timedOut: result.timedOut,
            aborted: result.aborted,
            passed,
            ...(reason === undefined ? {} : { reason }),
            ...(outputExcerpt.length > 0 ? { outputExcerpt } : {}),
            ...(simulation.seed === undefined ? {} : { seed: simulation.seed }),
            size,
            ...(metricsPath === undefined ? {} : { metricsPath }),
          });
          checks.push(check(command, passed, result.output, limits.outputExcerptLimit));
          if (metricsPath !== undefined && passed) {
            try {
              await access(metricsPath);
              metricArtifacts.push({
                name: `${surfaceId}:${simulation.id}:metrics:${size}`,
                path: metricsPath,
              });
            } catch {
              // metricsPath is pass-through; missing metrics files only fail declared expectations.
            }
          }
          if (!passed) {
            const seedText =
              simulation.seed === undefined ? "" : ` seed ${String(simulation.seed)}`;
            findings.push(
              finding(
                `Surface "${surfaceId}" simulation "${simulation.id}" failed at size ${size}${seedText}: ${reason ?? "exit expectation failed"}.`,
                `Reproduce: ${command}`,
              ),
            );
            stopSurface = true;
            break;
          }
        }
        if (stopSurface) {
          break;
        }
      }
    }
  } catch (error) {
    failure = error;
  } finally {
    let cleanupFailure: unknown;
    let hasCleanupFailure = false;
    try {
      if (handle !== undefined) {
        const terminated = await withCleanupTimeout(
          handle.terminate().then(() => undefined),
          CLEANUP_TIMEOUT_MS,
        );
        if (terminated.status === "rejected") {
          findings.push(
            finding(
              `Surface "${surfaceId}" termination failed: ${errorMessage(terminated.reason)}.`,
            ),
          );
        } else if (terminated.status === "timedOut") {
          findings.push(
            finding(`Surface "${surfaceId}" termination timed out after ${CLEANUP_TIMEOUT_MS}ms.`),
          );
        }
        let result: ManagedCommandResult | undefined;
        const exited = await withCleanupTimeout(handle.waitForExit(), CLEANUP_TIMEOUT_MS);
        if (exited.status === "fulfilled") {
          result = exited.value;
        } else if (exited.status === "rejected") {
          findings.push(
            finding(`Surface "${surfaceId}" waitForExit failed: ${errorMessage(exited.reason)}.`),
          );
        } else {
          findings.push(
            finding(`Surface "${surfaceId}" waitForExit timed out after ${CLEANUP_TIMEOUT_MS}ms.`),
          );
        }
        if (launchRecord !== undefined) {
          launchRecord.passed = launchPassed;
          launchRecord.exitCode = result?.exitCode ?? null;
          launchRecord.signal = result?.signal ?? null;
          launchRecord.timedOut = result?.timedOut ?? false;
          launchRecord.aborted = result?.aborted ?? false;
          const excerpt = clipOutput(result?.output ?? "", limits.outputExcerptLimit);
          if (excerpt.length > 0) {
            launchRecord.outputExcerpt = excerpt;
          }
        }
      }
      if (artifactScanDir !== undefined) {
        const scannedOutcome = await withCleanupTimeout(
          scanSurfaceArtifacts({
            surfaceId,
            artifactsDir: artifactScanDir,
            spec: surface.artifacts,
          }),
          CLEANUP_TIMEOUT_MS,
        );
        if (scannedOutcome.status === "rejected") {
          hasCleanupFailure = true;
          cleanupFailure = scannedOutcome.reason;
        } else if (scannedOutcome.status === "timedOut") {
          hasCleanupFailure = true;
          cleanupFailure = new Error(`Surface "${surfaceId}" artifact scan timed out.`);
        } else {
          const scanned = scannedOutcome.value;
          artifacts.push(...scanned.artifacts);
          findings.push(...scanned.findings);
          for (const metric of metricArtifacts) {
            if (!artifacts.some((artifact) => artifact.path === metric.path)) {
              artifacts.push({
                name: metric.name,
                path: metric.path,
                mediaType: inferMediaType(metric.path),
              });
            }
          }
          if (options.notifyArtifact !== undefined) {
            const notifyArtifact = options.notifyArtifact;
            const notified = await withCleanupTimeout(
              (async () => {
                for (const artifact of artifacts) {
                  await notifyArtifact(artifact.name, {
                    path: artifact.path,
                    mediaType: artifact.mediaType,
                  });
                }
              })(),
              CLEANUP_TIMEOUT_MS,
            );
            if (notified.status === "rejected") {
              hasCleanupFailure = true;
              cleanupFailure = notified.reason;
            } else if (notified.status === "timedOut") {
              hasCleanupFailure = true;
              cleanupFailure = new Error(`Surface "${surfaceId}" artifact notification timed out.`);
            }
          }
        }
      }
    } catch (error) {
      hasCleanupFailure = true;
      cleanupFailure = error;
    } finally {
      try {
        await rm(tempDir, { recursive: true, force: true });
      } finally {
        try {
          let remaining: string[] = [];
          try {
            remaining = await readdir(artifactsDir);
          } catch {
            remaining = [];
          }
          if (remaining.length === 0) {
            await rm(surfaceRoot, { recursive: true, force: true });
          }
        } finally {
          await rmdir(options.validationBase).catch(() => undefined);
        }
      }
    }
    if (hasCleanupFailure && failure === undefined) {
      failure = cleanupFailure;
    }
  }
  if (failure !== undefined) {
    throw failure;
  }
  return { checks, findings, commands, artifacts };
}

/**
 * Runs every declared surface with one call: allocate isolated ports/dirs,
 * launch and poll readiness, drive, simulate sizes ascending, scan artifacts,
 * then always terminate the process tree and remove owned temp dirs.
 */
export async function runSurfacePlan(options: RunSurfacePlanOptions): Promise<SurfacePlanResult> {
  const limits = resolveValidationLimits(options.limits);
  const validationBase = join(options.scratchDir, "validation");
  await mkdir(validationBase, { recursive: true });
  const entries = Object.entries(options.contract.surfaces);
  const settled = await Promise.allSettled(
    entries.map(([surfaceId, surface]) =>
      runSurface({
        surfaceId,
        surface,
        projectRoot: options.projectRoot,
        scratchDir: options.scratchDir,
        validationBase,
        limits,
        ...(options.notifyArtifact === undefined ? {} : { notifyArtifact: options.notifyArtifact }),
      }),
    ),
  );
  const results: SurfaceResult[] = [];
  let failure: unknown;
  let hasFailure = false;
  for (const outcome of settled) {
    if (outcome.status === "fulfilled") {
      results.push(outcome.value);
    } else if (!hasFailure) {
      hasFailure = true;
      failure = outcome.reason;
    }
  }
  if (hasFailure) {
    throw failure;
  }
  const checks: SurfaceCheck[] = [];
  const findings: SurfaceFinding[] = [];
  const commands: SurfaceCommandRecord[] = [];
  const artifacts: SurfaceArtifact[] = [];
  for (const result of results) {
    checks.push(...result.checks);
    findings.push(...result.findings);
    commands.push(...result.commands);
    artifacts.push(...result.artifacts);
  }
  return {
    checks: checks.slice(0, limits.maxChecks),
    findings: findings.slice(0, limits.maxFindings),
    commands,
    artifacts,
  };
}
