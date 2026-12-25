/**
 * Source-mode module hooks for the architecture checker CLI.
 *
 * Node strips TypeScript types for `.ts` files directly, but does not rewrite
 * the `.js` specifiers TypeScript emits. Register this from a launcher before
 * any `.ts` entry is loaded. A missing JavaScript sibling redirects to its
 * TypeScript sibling; in source mode (ARCH_SOURCE_MODE=1) a workspace package
 * root import resolves to `src/index.ts` when present, so an ignored stale
 * `dist/` build cannot silently run old code during development.
 *
 * This is the existing redirect home for the repository's unpublished
 * source-mode launcher. The published CLI's manifest rule-module loader owns a
 * deliberately narrower redirect in
 * `src/arch/rules/pipeline/rule-registry.ts`: only project-root-contained
 * relative `.js`/`.jsx`/`.mjs`/`.cjs` sibling fallbacks, registered only for
 * one synchronous rule-module load and always deregistered. Neither hook is a
 * silent duplicate: this one is process-wide source-mode tooling
 * (ARCH_SOURCE_MODE plus workspace-root redirects), not shipped in the package.
 * Its `.js`/`.jsx`/`.mjs`/`.cjs` extension map is duplicated in
 * `src/arch/rules/pipeline/rule-registry.ts` because the published CLI cannot
 * import this repo-local loader; keep both maps in sync.
 */

import { existsSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TYPESCRIPT_SIBLING = new Map([
  [".js", ".ts"],
  [".jsx", ".tsx"],
  [".mjs", ".mts"],
  [".cjs", ".cts"],
]);

function findPackageRoot(specifier, context) {
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  if (name === undefined || name === "") return null;
  let directory = context.parentURL?.startsWith("file:")
    ? dirname(fileURLToPath(context.parentURL))
    : process.cwd();
  for (;;) {
    const candidate = join(directory, "node_modules", ...name.split("/"));
    if (existsSync(join(candidate, "package.json"))) {
      return { root: realpathSync(candidate), name, subpath: specifier.slice(name.length) };
    }
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function resolveHook(specifier, context, nextResolve) {
  if (
    process.env.ARCH_SOURCE_MODE === "1" &&
    !specifier.startsWith(".") &&
    !specifier.startsWith("/") &&
    !specifier.startsWith("node:")
  ) {
    const found = findPackageRoot(specifier, context);
    if (found !== null && (found.subpath === "" || found.subpath === "/")) {
      const source = join(found.root, "src", "index.ts");
      if (existsSync(source)) {
        return { url: pathToFileURL(source).href, shortCircuit: true };
      }
    }
  }
  if (context.parentURL?.startsWith("file:") && specifier.startsWith(".")) {
    const url = new URL(specifier, context.parentURL);
    for (const [javascriptExtension, typescriptExtension] of TYPESCRIPT_SIBLING) {
      if (!url.pathname.endsWith(javascriptExtension)) continue;
      const sourceUrl = new URL(url.href);
      sourceUrl.pathname = `${url.pathname.slice(0, -javascriptExtension.length)}${typescriptExtension}`;
      if (!existsSync(url) && existsSync(sourceUrl)) {
        return { url: sourceUrl.href, shortCircuit: true };
      }
    }
  }
  return nextResolve(specifier, context);
}

registerHooks({ resolve: resolveHook });
