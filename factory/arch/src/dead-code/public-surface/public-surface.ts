/**
 * V-10's declared public surface: every `(file, exported name)` site a
 * published package exposes through its entry, followed transitively through
 * re-export specifiers.
 *
 * Choice (PA3): a TypeScript AST pass over the entry's export closure, with a
 * deterministic resolver. The amendment offers a second knip run with entry
 * exports excluded, but knip has no `--no-include-entry-exports` flag and no
 * config `extends`, so that path would mean a second full copy of
 * `knip.jsonc` that can drift. This pass answers the question the backlog
 * actually needs: *this* finding, at *this* file, is or is not exported from a
 * package entry.
 *
 * The surface also includes `src/api/**` under every published package: the
 * placement-doctrine amendment names `api/` as the sanctioned public seam, so
 * an api file's exports are declared public even when the entry does not
 * re-export them.
 *
 * Classification is fail-closed: a symbol the closure cannot reach is internal
 * dead export. Unresolvable chains are reported in `problems`, never silently
 * treated as public.
 */

import { computeSurface, type PublicSurface } from "./closure/closure.js";
import { discoverWorkspacePackages, type SurfaceIo } from "./discovery/discovery.js";

function siteKey(file: string, symbol: string): string {
  return `${file}\u0000${symbol}`;
}

/** The list a finding belongs to; an unreachable symbol is internal. */
export function classifyFindings(
  findings: readonly {
    readonly file: string;
    readonly symbol: string;
    readonly kind: "export" | "type";
  }[],
  sites: ReadonlySet<string>,
): {
  readonly file: string;
  readonly symbol: string;
  readonly kind: "export" | "type";
  readonly surface: "public" | "internal";
}[] {
  return findings.map((finding) => ({
    ...finding,
    surface: sites.has(siteKey(finding.file, finding.symbol)) ? "public" : "internal",
  }));
}

/** Discovers the workspace and measures every published package's surface. */
export function measureDeclaredPublicSurface(io: SurfaceIo): PublicSurface {
  return computeSurface(discoverWorkspacePackages(io), io);
}
