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
  import targets. The engine owns specifier extraction and target resolution;
  TypeScript/JavaScript source extraction is built in, and a component uses a
  registered parser kind (the built-in kind is `script-block`, which extracts
  `<script>` blocks). A component declaration needs a registered parser kind; a
  missing or unknown parser kind fails validation/parse closed. Assets are
  recorded imports with no node or edge; components are parsed nodes with their
  own edges and stay outside source rules, while separate component coverage
  still requires every declared component file to be reachable.
- **Path-only adapters** (`role: "path-only"`) declare an extension/language as
  first-class inventory for path, shape, naming and width rules only. Matching
  files appear in the analyzed graph as `language: "path-only"` entries with no
  TypeScript content parsing, no specifier extraction, no graph edges, and no
  unresolved-import diagnostics; TypeScript content/front-door/placement/concept
  parse rules skip them. A path-only tree may omit its tsconfig (an omitted path
  is allowed); an explicitly declared tsconfig path that does not exist still
  fails closed.

```json
{
  "adapters": [
    { "id": "svelte", "extension": ".svelte", "role": "component", "parser": "script-block" },
    { "id": "python", "extension": ".py", "role": "path-only" }
  ]
}
```

The runtime adapter registry is open at two programmatic hooks:
`createAdapterRegistry({ componentParsers, readSource })` from `@mountain/arch`
can register or override component parser kinds and replace the source-text
reader. Pass it to `runArchCheck({ root, adapterRegistry })` or
`buildGraph({ adapterRegistry })`; the reader is honored by graph construction
and by per-tree rule/placement contexts. Invalid registrations fail closed at
construction (a non-function `readSource`, malformed parser object, or empty
parser id). Parser kinds and reader are the exact injectable contract in this
slice: dependency specifier extraction and target resolution (TypeScript/
JavaScript plus relative adapter targets) are engine-internal and closed, so a
consumer cannot register a new semantic dependency adapter callback through the
registry; path-only declarations need no code registration. The CLI and
manifest validation use the built-in registry (`script-block`), so custom
parser kinds are a programmatic consumer seam.

Manifest validation fails closed with structured problems for malformed or null
adapter entries, unknown roles, invalid extensions/queries, duplicate ids or
`(extension, query)` pairs, one extension declared with two roles, a parser on
`asset`/`path-only`, a missing component parser, or a component parser kind
outside the supplied registry vocabulary. A declared dependency adapter that
matches an import but points at a missing/outside-tree target or a registered
component parse error also fails closed (resolution or parse diagnostic).

Unclassified source-like files under a tree root (common extensions such as
`.jsx`, `.vue`, `.astro`, `.mdx`, `.svelte`, `.py`, `.rs` and the other declared
candidates) fail coverage closed in every mode. A declared path-only adapter, a
tree exclude with a reason, or a `sourceOutOfScope` record clears that check. A
declared component adapter clears it only through the component-coverage lane:
its parser kind must be registered and the file must be an actual component node
in the tree graph (imported from analyzed source or another covered component),
so the declaration alone never whitelists an extension. Asset declarations never
clear it, and an unimported component stays closed in both the component and
source lanes. JavaScript `.js`/`.mjs`/`.cjs` retain their existing handling
(scripts/tooling are recorded explicitly where a project wants them analyzed).
No Python/Rust dependency extraction is implemented. Runtime baseline is Node 24
with TypeScript/JS adapter code; built-in parser kinds need no extra runtime
dependency.

## Programmatic surface

A consumer configures the checker with a JSON manifest in `<project-root>/.mountain/arch.manifest.json` loaded through `@mountain/policy`. Consumer rule modules are registered either through `runArchCheck({ root, rules })` / `runArchCheck({ root, ruleRegistry })` or by declaring project-root-relative paths in the manifest's `ruleModules` array; each module exports a rule-module array (named `rules`, default, a single exported array, or a CommonJS `module.exports` array), and the generic launcher loads them over the built-ins:

```sh
mountain-arch --check
```

Manifest `ruleModules` paths are validated fail-closed (non-empty, project-root-relative, `/`-separated, no traversal or escape from the project root) and loader errors name the offending module. A consumer rule module may be a compiled JS module (`.mjs`, `.cjs`, or `.js` under a package with the matching module type) or an erasable TypeScript module (`.ts`, runnable directly on Node 24's built-in type stripping). Erasable TS means type annotations, interfaces, type aliases and `import type`/`export type` work; enums, namespaces, parameter properties, decorators, JSX and tsconfig path mappings are unsupported without a bundler, so compile complex modules to JS first. The manifest's `rules` record supplies each rule's severity, anchor, fix and optional scope; a module may add a new rule id or override a built-in id.

The package exports typed authoring helpers and rule-module types for consumers: `defineRuleModule`, `defineRuleModules`, `RuleModule`, `TreeRuleModule`, `RepoRuleModule`, `DeclarativeRuleModule`, `RuleFunction`, `RepoRuleFunction`, `RuleContext`, `RepoRuleContext` and `createDiagnostic`. The launcher fails closed when a declared module is missing or malformed. The package contains no repository-specific paths or policy.

## External tool seams

`budgets.fileLines` models the file-size cap as data: `limit` plus the external tool `owner` and its `rule` id. The defaults are Biome (`owner: "biome"`, `rule: "style/noExcessiveLinesPerFile"`); a consumer may declare another tool (for example `owner: "eslint"`, `rule: "max-lines"`). Non-biome declarations validate, blank or malformed owner/rule values fail closed, and the checker still only reports the cap rather than reimplementing the tool.

The dead-code lane is opt-in through `--dead-code`; `--report` and `--check` never read knip config, an allowlist or pnpm workspace files. When invoked it defaults to `pnpm exec knip --production`, `knip.jsonc` and `dead-code.allowlist.json`, but a consumer policy pack can inject `runKnip`, `knipConfigPath`, `allowlistPath`, `backlogPath` and `packageRoots` (or `runDeadCodeCli` with custom `DeadCodeIo`) via `DeadCodePolicyConfig`. Declared package roots and the public-surface pass come from the manifest's `packageModel`, never from implicit `pnpm-workspace.yaml` / `package.json` discovery; the TrailStep policy pack wires the repository's existing knip review and allowlist defaults.

Built-in catalog constants (`BIOME_OWNED_RULE_IDS`, `METRIC_RULE_IDS`, `REPO_LEVEL_RULE_IDS`, `REVIEW_RULE_IDS`, `STRICT_RULE_IMPLEMENTATIONS`) describe only the built-in rule set. Classify any rule, including consumer rules, through the open registry (`DEFAULT_RULE_REGISTRY`, `createRuleRegistry`) and its `isPerTreeRuleId`/`isRepoLevelRuleId` helpers.

The source-mode launcher at `mountain/arch/launch.mjs` remains repository-local for this monorepo's own scripts; it is not part of the published contract. TrailStep's root script is one consumer example:

```sh
# package.json
"arch:check": "node mountain/trailstep-policy/launch.mjs"
```
