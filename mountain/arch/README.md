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

## Language adapters

Tree analysis has two adapter kinds, declared per tree in readable JSON under
`trees[].adapters`:

- **Dependency adapters** (`role: "asset"` or `"component"`) handle non-TypeScript
  import targets. Built-ins are TypeScript/JavaScript source and the Svelte
  `.svelte` `<script>` block parser (`parser: "script-block"`). A component
  declaration needs a registered parser kind; a missing parser fails closed as a
  parse error. Assets are recorded imports with no node or edge; components are
  parsed nodes with their own edges and stay outside source rules.
- **Path-only adapters** (`role: "path-only"`) declare an extension/language as
  first-class inventory for path, shape, naming and width rules. Matching files
  appear in the analyzed source set with no specifier extraction, no graph
  edges, and no unresolved-import diagnostics. A path-only tree may omit a
  tsconfig when it has no TypeScript inputs.

```json
{
  "adapters": [
    { "id": "svelte", "extension": ".svelte", "role": "component", "parser": "script-block" },
    { "id": "python", "extension": ".py", "role": "path-only" }
  ]
}
```

The adapter contract splits language-specific work from the engine: an
adapter supplies source reading, specifier extraction (written path plus
value/type kind), component/code parsing, and the target mapping; the engine
owns target resolution, grouping, and deterministic edge building. The
adapter registry is open: register a parser kind or source reader with
`createAdapterRegistry(...)` from `@mountain/arch` and pass it to
`runArchCheck({ root, adapterRegistry })` or `buildGraph({ adapterRegistry })`.
The CLI and manifest validation use the built-in registry (`script-block`), so
custom parser kinds are a programmatic consumer seam; path-only declarations
need no code registration. Malformed or null declarations fail validation with
structured manifest problems, and a declared parser kind outside the run's
registry fails closed.

Unclassified non-TypeScript source files under a tree root (common source
extensions such as `.py` and `.rs` not covered by a declared adapter) fail
coverage closed in every mode; declare a path-only adapter, exclude the path
with a reason, or record it in `sourceOutOfScope`. No Python/Rust dependency
extraction is implemented. Runtime baseline is Node 24 with TypeScript/JS
adapter code; built-in parser kinds need no extra runtime dependency.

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
