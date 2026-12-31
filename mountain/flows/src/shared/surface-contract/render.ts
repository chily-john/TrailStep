import type {
  SurfaceContractDocument,
  SurfaceDefinition,
  SurfaceDriveScenario,
  SurfaceReadiness,
  SurfaceSimulation,
} from "./surface-contract.types.js";

function quoteArgv(argv: readonly string[]): string {
  return argv
    .map((arg) =>
      /^[A-Za-z0-9_./:@%+=,-]+$/u.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`,
    )
    .join(" ");
}

function readinessLine(readiness: SurfaceReadiness): string {
  const target = readiness.url ?? readiness.pattern ?? "";
  const suffix = target.length > 0 ? ` ${target}` : "";
  const timeout =
    readiness.timeoutMs === undefined ? "" : ` (timeout ${String(readiness.timeoutMs)}ms)`;
  return `${readiness.kind}${suffix}${timeout}`;
}

function driveLine(scenario: SurfaceDriveScenario): string {
  const expect = scenario.expect;
  const expectations: string[] = [];
  if (expect?.exitCode !== undefined) {
    expectations.push(`exit ${String(expect.exitCode)}`);
  }
  if (expect?.stdoutPattern !== undefined) {
    expectations.push(`stdout /${expect.stdoutPattern}/`);
  }
  const suffix = expectations.length > 0 ? ` (expect ${expectations.join(", ")})` : "";
  const timeout = scenario.timeoutMs === undefined ? "" : ` [${String(scenario.timeoutMs)}ms]`;
  return `\`${scenario.id}\`: \`${quoteArgv(scenario.command)}\`${suffix}${timeout}`;
}

function simulationLine(simulation: SurfaceSimulation): string {
  const seed =
    simulation.seedFlag === undefined || simulation.seed === undefined
      ? ""
      : `, seed ${simulation.seedFlag} ${String(simulation.seed)}`;
  const metrics = simulation.metricsPath === undefined ? "" : `, metrics ${simulation.metricsPath}`;
  const timeout =
    simulation.timeoutMs === undefined ? "" : `, timeout ${String(simulation.timeoutMs)}ms`;
  return `\`${simulation.id}\`: \`${quoteArgv(simulation.command)}\`, sizes [${simulation.sizes.join(", ")}]${seed}${metrics}${timeout}`;
}

function surfaceLines(id: string, surface: SurfaceDefinition): string[] {
  const lines = [`### Surface \`${id}\` (${surface.kind})`, `- cwd: \`${surface.cwd}\``];
  if (surface.timeoutMs !== undefined) {
    lines.push(`- timeout: ${String(surface.timeoutMs)}ms`);
  }
  if (surface.launch !== undefined) {
    lines.push(`- launch: \`${quoteArgv(surface.launch.command)}\``);
    const envKeys = Object.keys(surface.launch.env ?? {}).sort();
    if (envKeys.length > 0) {
      // Render only variable names; values may hold secrets.
      lines.push(`- launch env keys: ${envKeys.join(", ")}`);
    }
  } else {
    lines.push("- launch: none");
  }
  if (surface.readiness !== undefined) {
    lines.push(`- readiness: ${readinessLine(surface.readiness)}`);
  }
  if (surface.drive !== undefined && surface.drive.length > 0) {
    lines.push("- drive:");
    for (const scenario of surface.drive) {
      lines.push(`  - ${driveLine(scenario)}`);
    }
  }
  if (surface.simulations !== undefined && surface.simulations.length > 0) {
    lines.push("- simulations:");
    for (const simulation of surface.simulations) {
      lines.push(`  - ${simulationLine(simulation)}`);
    }
  }
  if (surface.artifacts !== undefined) {
    const dir = surface.artifacts.dir ?? "{{artifacts}}";
    const expectations = surface.artifacts.expect.map((item) => {
      const media = item.mediaType === undefined ? "" : ` (${item.mediaType})`;
      const required = item.required ? "required" : "optional";
      return `${item.kind} \`${item.glob}\`${media} ${required}`;
    });
    lines.push(
      `- artifacts dir: \`${dir}\`` +
        (expectations.length > 0 ? `; expect: ${expectations.join("; ")}` : ""),
    );
  }
  return lines;
}

/**
 * Renders the `## Project surface contract` prompt block for prompt display.
 * Launch environment values are never rendered (keys only), so secrets stay
 * out of prompts. A missing contract renders an honest no-surfaces notice.
 */
export function surfaceContractSection(contract: SurfaceContractDocument | undefined): string {
  const sections: string[] = ["## Project surface contract"];
  if (contract === undefined) {
    sections.push(
      "Source: none (no .mountain/validation.json). No declared surfaces; the surface tier falls back to the verification realSurface command.",
    );
    return sections.join("\n\n");
  }
  sections.push("Source: .mountain/validation.json");
  const entries = Object.entries(contract.surfaces);
  if (entries.length === 0) {
    sections.push("No surfaces are declared.");
    return sections.join("\n\n");
  }
  for (const [id, surface] of entries) {
    sections.push(surfaceLines(id, surface).join("\n"));
  }
  return sections.join("\n\n");
}
