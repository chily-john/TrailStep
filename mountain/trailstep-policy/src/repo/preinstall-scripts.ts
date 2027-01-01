/**
 * Script entry-point rules: `scripts/` holds single-file repository entry
 * points. Two groups share the same strong guard:
 *
 * - pre-install-safe entries run before `pnpm install`; they cannot rely on
 *   installed dependencies or built output, so `node:` builtins only and no
 *   package source.
 * - post-install/post-build maintenance entries (for example
 *   `scripts/smoke-surface.ts`) require installed dependencies and/or built
 *   `dist/` artifacts, but remain single-file and use `node:` builtins only so
 *   they stay independent of the package module graph and cannot silently grow
 *   into multi-file maintenance code.
 *
 * The import guard therefore rejects relative runtime import/export specifiers
 * in every entry (resolving them would need a module graph or a compile step
 * the pre-install tree does not have); `node:` builtins and bare package
 * specifiers are syntactically allowed here.
 *
 * The allowlist guard keeps `scripts/` to one language plus shell wrappers:
 * TypeScript entry points (run through Node type stripping) and `.sh` boot
 * scripts. Multi-file maintenance code belongs in `mountain/`, where
 * dependencies and a build are available.
 */

/** The only extensions a file under `scripts/` may use. */
const SCRIPT_EXTENSIONS = [".ts", ".sh"] as const;

/** Script entry points that must run before `pnpm install`. */
export const PREINSTALL_SCRIPT_ENTRYPOINTS = [
  "scripts/arch-inventory.ts",
  "scripts/changed-lane.ts",
  "scripts/check-local-artifact-ignore.ts",
  "scripts/check-lockfile-sync.ts",
  "scripts/check-public-package-metadata.ts",
  "scripts/refresh-openviking-index.sh",
] as const;

/**
 * Post-install/post-build dev-maintenance script entry points. They need
 * installed dependencies and/or built dist artifacts, but keep the same
 * single-file, dependency-free-source guard as pre-install entries.
 */
export const MAINTENANCE_SCRIPT_ENTRYPOINTS = [
  "scripts/arch-sync.ts",
  "scripts/check-packed-consumer.ts",
  "scripts/pack-public-packages.ts",
  "scripts/sandbox.ts",
  "scripts/smoke-surface.ts",
  "scripts/validate-storage-cleaners.ts",
] as const;

/**
 * The complete `scripts/` entry point inventory: the union of the
 * pre-install-safe and post-build maintenance groups. Adding a legitimate entry
 * point is a deliberate edit to one of those literal lists, not a silent pass.
 */
export const SCRIPT_ENTRYPOINTS = [
  ...PREINSTALL_SCRIPT_ENTRYPOINTS,
  ...MAINTENANCE_SCRIPT_ENTRYPOINTS,
] as const;

/** One file whose extension is outside the `scripts/` allowlist. */
export interface ScriptAllowlistViolation {
  file: string;
  extension: string;
  message: string;
}

/** The file extension including the dot, or `(none)` for an extensionless file. */
function extensionOf(file: string): string {
  const name = file.slice(file.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");

  return dot <= 0 ? "(none)" : name.slice(dot);
}

/**
 * Returns one violation per file outside the `scripts/` allowlist. A `.js`,
 * `.cjs`, `.mjs`, or `.mts` entry point adds a second runtime to the one
 * directory that must run before `pnpm install`.
 * Pure: no filesystem access, so fixture cases stay fast and repo-independent.
 */
export function scriptAllowlistViolations(files: readonly string[]): ScriptAllowlistViolation[] {
  return files.flatMap((file) => {
    if (SCRIPT_EXTENSIONS.some((extension) => file.endsWith(extension))) {
      return [];
    }

    const extension = extensionOf(file);

    return [
      {
        file,
        extension,
        message:
          `${file}: extension is ${JSON.stringify(extension)}. Fix: scripts/ holds one language ` +
          "(TypeScript through Node type stripping) plus shell entry points; put multi-file " +
          "maintenance code in mountain/ instead of adding another runtime.",
      },
    ];
  });
}

/**
 * One alternation so a single `matchAll` pass returns every specifier in source
 * order and each statement is counted once: `from "…"` (named imports,
 * `import type`, `export … from`), `import("…")` (dynamic imports), and
 * `import "…"` (side-effect imports). Both quote styles are covered.
 */
const SPECIFIER = new RegExp(
  [
    String.raw`\bfrom\s*(?<fromQuote>['"])(?<fromSpecifier>[^'"]+)\k<fromQuote>`,
    String.raw`\bimport\s*\(\s*(?<dynamicQuote>['"])(?<dynamicSpecifier>[^'"]+)\k<dynamicQuote>`,
    String.raw`\bimport\s*(?<sideEffectQuote>['"])(?<sideEffectSpecifier>[^'"]+)\k<sideEffectQuote>`,
  ].join("|"),
  "gu",
);

/** Every module specifier written in `source`, in source order. */
export function importedSpecifiers(source: string): string[] {
  const specifiers: string[] = [];

  for (const match of source.matchAll(SPECIFIER)) {
    const specifier =
      match.groups?.fromSpecifier ??
      match.groups?.dynamicSpecifier ??
      match.groups?.sideEffectSpecifier;

    if (specifier) {
      specifiers.push(specifier);
    }
  }

  return specifiers;
}

/** The subset of specifiers that resolve relative to the file itself. */
export function relativeSpecifiers(source: string): string[] {
  return importedSpecifiers(source).filter(
    (specifier) => specifier.startsWith(".") || specifier.startsWith("/"),
  );
}

/**
 * Type-only declarations (`import type ... from`, `export type ... from`) are
 * erased by Node's TypeScript stripping, so they never need a pre-install
 * module graph. A script may therefore use a relative specifier solely to
 * carry a shared type contract; runtime relative imports remain rejected.
 */
const TYPE_ONLY_STATEMENT = /\b(?:import|export)\s+type\b[\s\S]*?\bfrom\s*(['"])[^'"]+\1\s*;?/gu;

/** Relative specifiers that survive into the pre-install runtime. */
export function runtimeRelativeSpecifiers(source: string): string[] {
  return relativeSpecifiers(source.replace(TYPE_ONLY_STATEMENT, ""));
}

/**
 * Paths a root manifest script invokes directly as `node scripts/<file>`.
 * Used to prove every documented scripts/ entry point still exists.
 */
export function preinstallScriptPaths(scripts: Record<string, string>): string[] {
  return Object.values(scripts)
    .filter((command) => command.startsWith("node scripts/"))
    .map((command) => command.split(/\s+/u)[1] ?? "");
}
