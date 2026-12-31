import type {
  SurfaceContractDocument,
  SurfaceDefinition,
  SurfaceDriveScenario,
  SurfaceReadiness,
  SurfaceSimulation,
} from "./surface-contract.types.js";

/** Quotes an argv vector for prompt/check display without changing what was executed. */
export function formatArgv(argv: readonly string[]): string {
  return argv
    .map((arg) =>
      /^[A-Za-z0-9_./:@%+=,-]+$/u.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`,
    )
    .join(" ");
}

/**
 * Keeps one rendered contract value on a single prompt line and stops a value
 * from breaking out of its markdown code span.
 */
function sanitize(value: string): string {
  let result = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      result += " ";
    } else if (char === "`") {
      result += "'";
    } else {
      result += char;
    }
  }
  return result;
}

function renderArgv(argv: readonly string[]): string {
  return formatArgv(argv.map(sanitize));
}

function readinessLine(readiness: SurfaceReadiness): string {
  const target = readiness.url ?? readiness.pattern ?? "";
  const suffix = target.length > 0 ? ` ${sanitize(target)}` : "";
  const timeout =
    readiness.timeoutMs === undefined ? "" : ` (timeout ${String(readiness.timeoutMs)}ms)`;
  return `${sanitize(readiness.kind)}${suffix}${timeout}`;
}

function driveLine(scenario: SurfaceDriveScenario): string {
  const expect = scenario.expect;
  const expectations: string[] = [];
  if (expect?.exitCode !== undefined) {
    expectations.push(`exit ${String(expect.exitCode)}`);
  }
  if (expect?.stdoutPattern !== undefined) {
    expectations.push(`stdout /${sanitize(expect.stdoutPattern)}/`);
  }
  const suffix = expectations.length > 0 ? ` (expect ${expectations.join(", ")})` : "";
  const timeout = scenario.timeoutMs === undefined ? "" : ` [${String(scenario.timeoutMs)}ms]`;
  return `\`${sanitize(scenario.id)}\`: \`${renderArgv(scenario.command)}\`${suffix}${timeout}`;
}

function simulationLine(simulation: SurfaceSimulation): string {
  const seed =
    simulation.seedFlag === undefined || simulation.seed === undefined
      ? ""
      : `, seed ${sanitize(simulation.seedFlag)} ${String(simulation.seed)}`;
  const metrics =
    simulation.metricsPath === undefined ? "" : `, metrics ${sanitize(simulation.metricsPath)}`;
  const timeout =
    simulation.timeoutMs === undefined ? "" : `, timeout ${String(simulation.timeoutMs)}ms`;
  return `\`${sanitize(simulation.id)}\`: \`${renderArgv(simulation.command)}\`, sizes [${simulation.sizes.join(", ")}]${seed}${metrics}${timeout}`;
}

function surfaceLines(id: string, surface: SurfaceDefinition): string[] {
  const lines = [
    `### Surface \`${sanitize(id)}\` (${sanitize(surface.kind)})`,
    `- cwd: \`${sanitize(surface.cwd)}\``,
  ];
  if (surface.timeoutMs !== undefined) {
    lines.push(`- timeout: ${String(surface.timeoutMs)}ms`);
  }
  if (surface.launch !== undefined) {
    lines.push(`- launch: \`${renderArgv(surface.launch.command)}\``);
    const envKeys = Object.keys(surface.launch.env ?? {})
      .sort()
      .map(sanitize);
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
    const dir = sanitize(surface.artifacts.dir ?? "{{artifacts}}");
    const expectations = surface.artifacts.expect.map((item) => {
      const media = item.mediaType === undefined ? "" : ` (${sanitize(item.mediaType)})`;
      const required = item.required ? "required" : "optional";
      return `${sanitize(item.kind)} \`${sanitize(item.glob)}\`${media} ${required}`;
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
export function surfaceContractSection(
  contract: SurfaceContractDocument | undefined,
  mode: "working" | "readonly" = "working",
): string {
  const sections: string[] = ["## Project surface contract"];
  const readonlySuffix =
    mode === "readonly"
      ? [
          "Read-only context: this review/retro does not run or gate on declared surfaces. Report absence or unobserved surfaces honestly.",
        ]
      : [];
  if (contract === undefined) {
    sections.push(
      "Source: none (no .mountain/validation.json). No declared surfaces; the surface tier falls back to the verification realSurface command.",
    );
    sections.push(...readonlySuffix);
    return sections.join("\n\n");
  }
  sections.push("Source: .mountain/validation.json");
  const entries = Object.entries(contract.surfaces);
  if (entries.length === 0) {
    sections.push("No surfaces are declared.");
    sections.push(...readonlySuffix);
    return sections.join("\n\n");
  }
  for (const [id, surface] of entries) {
    sections.push(surfaceLines(id, surface).join("\n"));
  }
  sections.push(...readonlySuffix);
  return sections.join("\n\n");
}
