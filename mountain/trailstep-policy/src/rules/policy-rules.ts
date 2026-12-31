/**
 * TrailStep's own policy-pack rules, registered through the checker's open
 * rule registry and enabled by rule specs in `.mountain/arch.manifest.json`.
 * These repo-shape rules are TrailStep-only: they do not ship in
 * `@mountain/arch` or `@mountain/policy`.
 */

import { createDiagnostic, type RepoRuleModule } from "@mountain/arch";
import type { ArchManifest } from "@mountain/policy";
import {
  EXPORT_SURFACE_EXEMPTIONS,
  type LintEntrypointShape,
  lintEntrypointViolations,
  type PackageExportsShape,
  type PackageTsconfigShape,
  packageExportsViolations,
  packageTsconfigViolations,
  runtimeRelativeSpecifiers,
  scriptAllowlistViolations,
  sharedTsconfigViolations,
  type TurboConfigShape,
  turboCacheInputViolations,
} from "../repo/repo.js";

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function packageManifest(context: Parameters<RepoRuleModule["run"]>[1], dir: string): unknown {
  return parseJson(context.readText(`${dir}/package.json`));
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function packageDirectories(context: Parameters<RepoRuleModule["run"]>[1]): readonly string[] {
  return context.listWorkspacePackages();
}

/** TrailStep's repo rules are package/workspace policy; no package model means skip. */
function hasPackageModel(context: Parameters<RepoRuleModule["run"]>[1]): boolean {
  return context.registry.packageModel !== undefined;
}

function diagnostic(
  manifest: ArchManifest,
  ruleId: string,
  file: string,
  target: string,
  message: string,
) {
  return createDiagnostic(manifest, ruleId, {
    file,
    target,
    message,
    line: null,
    column: null,
  });
}

const packageExportsRule: RepoRuleModule = {
  id: "R-package-exports",
  appliesTo: "repo-level",
  run: (manifest, context) => {
    if (!hasPackageModel(context)) return [];
    const diagnostics = [];
    for (const dir of packageDirectories(context)) {
      const parsed = asRecord(packageManifest(context, dir));
      if (parsed === undefined) continue;
      const shape: PackageExportsShape = {
        ...(typeof parsed.name === "string" ? { name: parsed.name } : {}),
        ...(typeof parsed.private === "boolean" ? { private: parsed.private } : {}),
        ...(parsed.exports === undefined ? {} : { exports: parsed.exports }),
      };
      for (const violation of packageExportsViolations(shape, EXPORT_SURFACE_EXEMPTIONS)) {
        diagnostics.push(
          diagnostic(
            manifest,
            "R-package-exports",
            `${dir}/package.json`,
            violation.key,
            `${violation.key} is ${JSON.stringify(violation.actual)}. Fix: ${violation.fix}.`,
          ),
        );
      }
    }
    return diagnostics;
  },
};

const PACKAGE_TSCONFIG_EXEMPTIONS = new Map([
  ["engine/dashboard", "Svelte/Vite app needs moduleResolution: Bundler and Svelte types."],
]);

const packageTsconfigRule: RepoRuleModule = {
  id: "R-package-tsconfig",
  appliesTo: "repo-level",
  run: (manifest, context) => {
    if (!hasPackageModel(context)) return [];
    const diagnostics = [];
    for (const dir of packageDirectories(context)) {
      if (PACKAGE_TSCONFIG_EXEMPTIONS.has(dir)) continue;
      const parsed = asRecord(parseJson(context.readText(`${dir}/tsconfig.json`)));
      if (parsed === undefined) continue;
      const config: PackageTsconfigShape = parsed;
      for (const violation of packageTsconfigViolations(config)) {
        diagnostics.push(
          diagnostic(
            manifest,
            "R-package-tsconfig",
            `${dir}/tsconfig.json`,
            violation.key,
            `${violation.key} is ${JSON.stringify(violation.actual)}. Fix: ${violation.fix}.`,
          ),
        );
      }
    }
    for (const file of ["tsconfig.base.json", "tsconfig.json"]) {
      const parsed = asRecord(parseJson(context.readText(file)));
      if (parsed === undefined) continue;
      for (const violation of sharedTsconfigViolations(parsed)) {
        diagnostics.push(
          diagnostic(
            manifest,
            "R-package-tsconfig",
            file,
            violation.key,
            `${violation.key} is ${JSON.stringify(violation.actual)}. Fix: ${violation.fix}.`,
          ),
        );
      }
    }
    return diagnostics;
  },
};

const preinstallScriptsRule: RepoRuleModule = {
  id: "R-preinstall-scripts",
  appliesTo: "repo-level",
  run: (manifest, context) => {
    if (!hasPackageModel(context)) return [];
    const diagnostics = [];
    const files = context.listFiles("scripts");
    for (const violation of scriptAllowlistViolations(files)) {
      diagnostics.push(
        diagnostic(
          manifest,
          "R-preinstall-scripts",
          violation.file,
          violation.extension,
          violation.message,
        ),
      );
    }
    for (const file of files.filter((entry) => entry.endsWith(".ts"))) {
      const source = context.readText(file);
      if (source === undefined) continue;
      for (const specifier of runtimeRelativeSpecifiers(source)) {
        diagnostics.push(
          diagnostic(
            manifest,
            "R-preinstall-scripts",
            file,
            specifier,
            `relative import "${specifier}". Fix: scripts/ entries stay single-file and dependency-free; use node: builtins only and put multi-file maintenance code in mountain/.`,
          ),
        );
      }
    }
    return diagnostics;
  },
};

const turboCacheInputsRule: RepoRuleModule = {
  id: "R-turbo-cache-inputs",
  appliesTo: "repo-level",
  run: (manifest, context) => {
    if (!hasPackageModel(context)) return [];
    const parsed = asRecord(parseJson(context.readText("turbo.json")));
    if (parsed === undefined) return [];
    return turboCacheInputViolations(parsed as TurboConfigShape).map((violation) =>
      diagnostic(manifest, "R-turbo-cache-inputs", "turbo.json", violation.key, violation.message),
    );
  },
};

const lintEntrypointRule: RepoRuleModule = {
  id: "R-lint-entrypoint",
  appliesTo: "repo-level",
  run: (manifest, context) => {
    if (!hasPackageModel(context)) return [];
    const rootManifest = asRecord(parseJson(context.readText("package.json"))) ?? {};
    const packages = packageDirectories(context).flatMap((dir) => {
      const parsed = asRecord(parseJson(context.readText(`${dir}/package.json`)));
      return parsed === undefined ? [] : [{ directory: dir, manifest: parsed }];
    });
    const turbo = asRecord(parseJson(context.readText("turbo.json")));
    const shape: LintEntrypointShape = {
      packages,
      ...(turbo === undefined ? {} : { turboTasks: turbo.tasks as Record<string, unknown> }),
      rootManifest,
    };
    return lintEntrypointViolations(shape).map((violation) =>
      diagnostic(manifest, "R-lint-entrypoint", "package.json", violation.key, violation.message),
    );
  },
};

/** TrailStep policy-pack repo-level rules. */
export const TRAILSTEP_RULES: readonly RepoRuleModule[] = [
  packageExportsRule,
  packageTsconfigRule,
  preinstallScriptsRule,
  turboCacheInputsRule,
  lintEntrypointRule,
];
