# @mountain/arch

Generic architecture checker: graph engine, open rule registry, scorecard, SARIF, changed-scope analysis, ratchet, explain, and the knip-backed dead-code lane.

## Published CLI

`@mountain/arch` publishes the `mountain-arch` binary from its built `dist/` entry. Install it beside `@mountain/policy`:

```sh
pnpm add -D @mountain/arch @mountain/policy
pnpm exec mountain-arch --check
```

By default the CLI starts at the invocation cwd and walks up parent directories until it finds `<project>/.mountain/arch.manifest.json`. It needs no `pnpm-workspace.yaml`, root `package.json`, or git repository for `--report` or `--check`; only `--changed` and `--ratchet` invoke git, against the resolved project root. Project-location overrides:

- `--root <dir>` — explicit project root; skips upward discovery.
- `--config-dir <name>` — config directory name inside the project root (default `.mountain`), matching `configDirectory` in `@mountain/policy`'s loader. It relocates config discovery only; default generated artifacts stay under `<project>/.mountain/arch/` unless the manifest's `scorecardPath` overrides them.
- `--manifest <path>` — explicit manifest file path. A relative path resolves against `--root` when given, otherwise the invocation cwd.

Generated artifacts default under `<project>/.mountain/arch/` (`architecture-scorecard.json`, `dead-code-backlog.json`) unless the manifest's `scorecardPath` or policy config overrides them; `--config-dir` does not move this default.

`--ratchet` requires the manifest to live inside the resolved project root (including a root-level manifest selected with `--manifest` or `--config-dir .`) so the base worktree can load the same config; an explicit manifest outside `--root` fails closed with exit 2.

## Minimal manifest

A single-tree TypeScript project can start with the minimal manifest profile: `schemaVersion: 1` and one tree. Omitted ranks, package layers, rosters, folder lexicon, conventions, budgets and rules fall back to neutral generic defaults, while full manifest features remain available when declared.

```json
{
  "schemaVersion": 1,
  "trees": [{ "id": "site", "root": "." }]
}
```

`--check` and `--report` validate the manifest against the resolved project root and exit 2 on a missing/unsupported `schemaVersion` or malformed declared fields.

Trees can be any project-relative folder root (a single app, game, website or library tree, or a package-free multi-tree hierarchy). Package/workspace rules are opt-in: declare `packageModel: { "packages": ["<root>", ...] }` in the manifest to run the built-in package boundary rule (`G9`) and expose those roots to consumer repo rules. Without `packageModel`, no `pnpm-workspace.yaml`/`package.json` discovery feeds tree analysis and package rules skip cleanly; a malformed declared model (including non-canonical, duplicate, or tree-less package roots) fails closed with structured manifest validation.

## Programmatic surface

A consumer configures the checker with a JSON manifest in `<project-root>/.mountain/arch.manifest.json` loaded through `@mountain/policy`. Consumer rule modules are registered either through `runArchCheck({ root, manifest?, rules })` or by declaring project-root-relative paths in the manifest's `ruleModules` array; each module exports a rule-module array (named `rules`, default, or its single exported array), and the generic launcher loads them over the built-ins:

```sh
mountain-arch --check
```

The launcher fails closed when a declared module is missing or malformed. The package contains no repository-specific paths or policy.

The source-mode launcher at `mountain/arch/launch.mjs` remains repository-local for this monorepo's own scripts; it is not part of the published contract. TrailStep's root script is one consumer example:

```sh
# package.json
"arch:check": "node mountain/trailstep-policy/launch.mjs"
```
