# @mountain/arch

Generic architecture checker for TypeScript/JavaScript projects: graph engine, open rule registry, scorecard, SARIF, changed-scope analysis, ratchet, explain, and the knip-backed dead-code lane.

The package contains no repository-specific paths, rule names, or policy values. TrailStep's own values, repo rules, artifact writers and dead-code configuration live in its consumer policy pack `@mountain/trailstep-policy` and `.mountain/arch.manifest.json`; they are one consumer of this generic package.

## Install and published CLI

Install `@mountain/arch` beside `@mountain/policy` and run the published `mountain-arch` binary:

```sh
npm install --save-dev @mountain/arch @mountain/policy
npx mountain-arch --check
# pnpm equivalent
pnpm add -D @mountain/arch @mountain/policy
pnpm exec mountain-arch --check
```

`@mountain/arch` publishes the `mountain-arch` bin from its built `dist/cli/cli.js` entry and exports `dist/index.js` / `dist/index.d.ts`. The repo-local `mountain/arch/launch.mjs` source launcher is not part of the published contract; it remains a monorepo convenience that runs the TypeScript source through the development loader.

## Config discovery

By default the CLI starts at the invocation cwd and walks up parent directories until `<project>/.mountain/arch.manifest.json` is found. Discovery needs no `pnpm-workspace.yaml`, root `package.json`, or git repository for `--report` or `--check`. Only `--changed` and `--ratchet` invoke git, against the resolved project root.

Project-location overrides:

- `--root <dir>` — explicit project root; skips upward discovery.
- `--config-dir <name>` — config directory name inside the project root (default `.mountain`), matching `configDirectory` in `@mountain/policy`'s loader. It relocates config discovery only; default generated artifacts stay under `<project>/.mountain/arch/` unless the manifest's `scorecardPath` overrides them.
- `--manifest <path>` — explicit manifest file path. A relative path resolves against `--root` when given, otherwise the invocation cwd.

Generated artifacts default under `<project>/.mountain/arch/` (`architecture-scorecard.json`, `dead-code-backlog.json`) unless the manifest's `scorecardPath` or policy config overrides them; `--config-dir` does not move this default. `--ratchet` requires the manifest to live inside the resolved project root (including a root-level manifest selected with `--manifest` or `--config-dir .`) so the base worktree can load the same config; an explicit manifest outside `--root` fails closed with exit 2.

The programmatic equivalents are exported by `@mountain/policy`: `resolveArchProjectLocation`, `archManifestPath`, `loadArchRegistry`, and `MOUNTAIN_CONFIG_DIRECTORY` / `ARCH_MANIFEST_FILE`.

## Minimal manifest and `mountain-init` inputs

A manifest must declare `schemaVersion: 1`; missing or unsupported versions fail closed in the loader and validator, and the CLI exits 2. The minimal single-tree TypeScript profile needs only the schema version and one tree (its kebab-case `id`, optional `root` defaulting to `.`, and the matching `tsconfig.json`). Omitted optional fields receive neutral generic defaults:

```json
{
  "schemaVersion": 1,
  "trees": [{ "id": "site", "root": "." }]
}
```

`--check` and `--report` validate the manifest against the resolved project root and exit 2 on a missing/unsupported `schemaVersion` or malformed declared fields (`manifest-field-invalid` etc.; declared `null` values are rejected rather than masked by defaults).

Omitted ranks/unranked groups, package layers, roster tables (`concepts`, `facts`, `ruleHomes`), conventions, budgets and rules fall back to neutral generic defaults (`DEFAULT_RULE_PACK`, `DEFAULT_TREE_CONVENTIONS`, `DEFAULT_BUDGETS`, `DEFAULT_DOC_URI`, etc. from `@mountain/policy`), while explicit malformed values are still rejected fail-closed. An omitted `folderLexicon` is deliberately left undeclared rather than defaulted: N-4 is inert for a tree until the manifest declares a lexicon. There are no built-in project-shape presets beyond this minimal profile; every aspect is overridable as manifest data. These defaults plus the minimal profile are the target config inputs for a future `mountain-init` generator (no named presets or profile composition are shipped in this package).

## Project shape model

The manifest describes the project shape as data, so a single app, game, website, library or monorepo can be modeled with only the fields it uses:

- `trees` — arbitrary project-relative folder roots, each with a kebab-case `id`, `layer`, `gate` (`block`/`report`), optional `tsconfig`, `include`/`exclude`, `sourceExtensions`, per-tree `conventions`, `ranks`, `unrankedGroups`, `typeOnlyFamilies`, `contractFamilyRoots`, `dispatchers`, `concepts`, `facts`, `ruleHomes`, and `folderLexicon`. Each tree `root` must be canonical (`"."` or a normal project-relative path; aliases and canonical duplicates fail closed as structured problems).
- `treeLayers` — ordered layer vocabulary used by the optional package rule (`G9`).
- Rank layers: `ranks[]` (`rank`, `docGroups`, `forbiddenPeers`, `groups[]` with `name`, `root`, `targetGroup`) and `unrankedGroups[]` (`name`, `root`, `targetGroup`, `allowedImportRanks`). Rank levels and group names are open validated strings/numbers; no fixed ladder is required.
- Conventions: `internalFolder`, `publicSurfaceFolder`, `crossCuttingTestFolder`, test/type-only/schema suffixes, fixture folder names, banned folder names, reserved filenames, thresholds and concept-overlap settings.
- Budgets: `folderWidth.owner.gate`, `folderWidth.bandRoot.gate`, and `fileLines` (`{ limit, owner, rule }`).
- Scopes: rule and demotion `scope` accepts `include`/`exclude` project-relative globs and `groups`/`ranks` selectors; unknown keys fail closed.
- Demotion records: `demotionProtocol` plus `demotions[]` (`rule`, `scope`, `from: "strict"`, `to: "report"`, `noiseCount`, `reason`, `reviewedCommit`, `expiresAt`), validated with expiry against the review date.
- `packageModel` (optional): `{ "packages": ["<project-relative-root>", ...] }`. When omitted, generic tree analysis never reads `pnpm-workspace.yaml`, workspace globs or `package.json`, and package-level rules (`G9` and consumer package rules) skip cleanly. When declared, each root must be canonical, unique, match a declared tree root, and carry a `package.json`; tree membership is checked before reading `package.json`, and malformed declarations fail closed as structured validation problems.

## Language adapters

Tree analysis has two adapter kinds, declared per tree in readable JSON under `trees[].adapters`:

- **Dependency adapters** (`role: "asset"` or `"component"`) handle non-TypeScript import targets. The engine owns specifier extraction and target resolution; TypeScript/JavaScript source extraction is built in, and a component uses a registered parser kind (the built-in kind is `script-block`, which extracts `<script>` blocks). A component declaration needs a registered parser kind; a missing or unknown parser kind fails validation/parse closed. Assets are recorded imports with no node or edge; components are parsed nodes with their own edges and stay outside source rules, while separate component coverage still requires every declared component file to be reachable.
- **Path-only adapters** (`role: "path-only"`) declare an extension/language as first-class inventory for path, shape, naming and width rules only. Matching files appear in the analyzed graph as `language: "path-only"` entries with no TypeScript content parsing, no specifier extraction, no graph edges, and no unresolved-import diagnostics; TypeScript content/front-door/placement/concept parse rules skip them. A path-only tree may omit its tsconfig (an omitted path is allowed); an explicitly declared tsconfig path that does not exist still fails closed.

```json
{
  "adapters": [
    { "id": "svelte", "extension": ".svelte", "role": "component", "parser": "script-block" },
    { "id": "python", "extension": ".py", "role": "path-only" }
  ]
}
```

Manifest validation fails closed with structured problems for malformed or null adapter entries, unknown roles, invalid extensions/queries, duplicate ids or `(extension, query)` pairs, one extension declared with two roles, a parser on `asset`/`path-only`, a missing component parser, or a component parser kind outside the supplied registry vocabulary. A declared dependency adapter that matches an import but points at a missing/outside-tree target or a registered component parse error also fails closed (resolution or parse diagnostic).

Unclassified source-like files under a tree root (common extensions such as `.jsx`, `.vue`, `.astro`, `.mdx`, `.svelte`, `.py`, `.rs` and the other declared candidates) fail coverage closed in every mode. A declared path-only adapter, a tree exclude with a reason, or a `sourceOutOfScope` record clears that check. A declared component adapter clears it only through the component-coverage lane: its parser kind must be registered and the file must be an actual component node in the tree graph (imported from analyzed source or another covered component), so the declaration alone never whitelists an extension. Asset declarations never clear it, and an unimported component stays closed in both the component and source lanes. JavaScript `.js`/`.mjs`/`.cjs` retain their existing handling (scripts/tooling are recorded explicitly where a project wants them analyzed). No Python/Rust dependency extraction is implemented.

Runtime baseline is Node 24 with TypeScript/JS adapter code; built-in parser kinds need no extra runtime dependency. The runtime adapter registry is open at two programmatic hooks: `createAdapterRegistry({ componentParsers, readSource })` can register or override component parser kinds and replace the source-text reader. Pass it to `runArchCheck({ root, adapterRegistry })` or `buildGraph({ adapterRegistry })`; the reader is honored by graph construction and per-tree rule/placement contexts. Invalid registrations fail closed at construction (a non-function `readSource`, malformed parser object, or empty parser id). Parser kinds and the source reader are the exact injectable contract in this slice: dependency specifier extraction and target resolution (TypeScript/JavaScript plus relative adapter targets) are engine-internal and closed, so a consumer cannot register a new semantic dependency adapter callback through the registry; path-only declarations need no code registration. The CLI and manifest validation use the built-in registry (`script-block`), so custom parser kinds are a programmatic consumer seam.

## Programmatic API

`@mountain/arch` exports `runArchCheck(options)` where `options` accepts:

- `root` — project root.
- `manifest` (optional) — pass an already-loaded `ArchRegistry` instead of loading `<root>/.mountain/arch.manifest.json`.
- `configDirectory` and `fileName` (optional) — loader overrides matching `loadArchRegistry`.
- `rules` (optional) — extra `RuleModule`s layered over the built-ins; a duplicate id overrides a built-in id.
- `ruleRegistry` (optional) — a pre-built `RuleRegistry` (mutually exclusive with `rules`).
- `adapterRegistry` (optional) — runtime adapter registry layered over `DEFAULT_ADAPTER_REGISTRY`.

The CLI accepts the same config discovery inputs (`--root`, `--config-dir`, `--manifest`) and injects options via `runCli(argv, deps)` for custom launchers. `--report` writes the scorecard and exits 0, `--check` writes the scorecard and exits 1 on strict findings in `block` trees, `--changed` runs the strict set scoped to touched files, `--ratchet --base <ref>` compares merge base against HEAD, `--dead-code` runs the dead-code lane, and `--explain <rule>` renders one rule. `--emit-skill`/`--emit-prompt` write consumer artifacts from the manifest, but only through consumer-injected `deps.artifactWriters.renderSkill`/`renderPrompt` (with optional `skillArtifactPath`/`promptArtifactPath`); the published `mountain-arch` bin ships no artifact writer and exits 2 with `no skill emitter is configured for this consumer` / `no prompt emitter is configured for this consumer` unless a consumer launcher or programmatic `runCli(argv, deps)` injects one (as `@mountain/trailstep-policy` does). `--help` documents every option.

`--changed` base selection is an explicit `--base <ref>`; without one, a dirty working tree compares against HEAD and a clean tree uses the tracked upstream or `origin/main`, `main`, `origin/master`, `master`; a branch name also tries `origin/<ref>`. Every explicit base resolves a merge base against HEAD, a dirty working tree keeps staged, unstaged and untracked changes alongside the base diff, and an unresolvable ref or missing merge base exits 2 (never a HEAD-only fallback). Explicit `--base HEAD` is the supported push-to-main no-op. `--ratchet` still requires an explicit `--base`.

## Custom rules, JS and erasable TypeScript modules

A consumer configures the checker with a JSON manifest in `<project-root>/.mountain/arch.manifest.json` loaded through `@mountain/policy`. Consumer rule modules are registered either through `runArchCheck({ root, rules })` / `runArchCheck({ root, ruleRegistry })` or by declaring project-root-relative paths in the manifest's `ruleModules` array; each module exports a rule-module array (named `rules`, default, a single exported array, or a CommonJS `module.exports` array), and the generic launcher loads them over the built-ins:

```sh
mountain-arch --check
```

Manifest `ruleModules` paths are validated fail-closed (non-empty, project-root-relative, `/`-separated, no traversal or escape from the project root) and loader errors name the offending module with a structured problem code (`rule-modules-invalid`, `rule-module-path-invalid`, `rule-module-duplicate`, `rule-module-missing`, `rule-module-malformed`, `rule-module-unsupported-syntax`, `rule-module-load-failed`). A declared path that is missing or not a file is `rule-module-missing`; a declared module that exists but fails while loading a nested import or executing is `rule-module-load-failed` with the missing specifier preserved in the message; unsupported TypeScript syntax is `rule-module-unsupported-syntax`. A consumer rule module may be a compiled JS module (`.mjs`, `.cjs`, or `.js` under a package with the matching module type) or an erasable TypeScript module (`.ts`, runnable directly on Node 24's built-in type stripping). Erasable TS means type annotations, interfaces, type aliases and `import type`/`export type` work; enums, namespaces, parameter properties, decorators, JSX and tsconfig path mappings are unsupported without a bundler (unsupported TypeScript syntax fails closed as `rule-module-unsupported-syntax`), so compile complex modules to JS first. The manifest's `rules` record supplies each rule's severity, anchor, fix and optional scope; a module may add a new rule id or override a built-in id (for example replacing `G8` with a consumer implementation).

While manifest rule modules load synchronously, the loader registers a narrow Node resolve hook scoped to the canonical project root: a relative `.js`/`.jsx`/`.mjs`/`.cjs` specifier whose literal target does not exist and whose `.ts`/`.tsx`/`.mts`/`.cts` sibling exists resolves to that sibling. The hook is deregistered in a `finally` on success, failure and unsupported syntax, so it never affects later imports. The repository source launcher's process-wide `typescript-loader.mjs` hook remains the unpublished source-mode tool (`ARCH_SOURCE_MODE` plus workspace-root redirects); it is not the published manifest-loader mechanism.

### `.ts` rule modules and Node's package module type

Node's nearest package.json `"type"` governs how a `.ts` rule module is interpreted under Node's type stripping:

- `"type": "module"` (or a `.mts` file, which is always ESM, or an `.mjs` wrapper) loads ESM syntax (`import`/`export`).
- No nearest package.json uses Node's syntax detection, so import/export syntax is loaded as ESM without a typeless warning.
- A nearest package.json present without `"type"` also uses Node's syntax detection: an ESM-syntax `.ts` rule module (`import`/`export`) is loaded as ESM but Node emits a `MODULE_TYPELESS_PACKAGE_JSON` warning on stderr even when the check succeeds; a CommonJS-syntax `.ts` module (`require`/`module.exports`) loads as CommonJS and can succeed with empty stderr.
- `"type": "commonjs"` (or `.cts`) treats `.ts` as CommonJS. An import-led `.ts` emits Node's `Failed to load the ES module ...` warning plus `SyntaxError: Cannot use import statement outside a module`; an export-only `.ts` emits the warning plus `SyntaxError: Unexpected token 'export'`. CommonJS-syntax `.ts` (`require`/`module.exports`) works there.

For an ESM-syntax `.ts` rule module, set `"type": "module"` in the nearest package.json or use `.mts`/`.mjs`. Those two ESM-in-CJS syntax failures stay `rule-module-load-failed` and append a hint naming those fixes; the checker never forces ESM or transpiles. Other syntax/load errors never get that hint. Node may print its own warning lines to stderr — including a `MODULE_TYPELESS_PACKAGE_JSON` warning for an ESM-syntax `.ts` rule module when a nearest package.json is present without `"type"` even though the check succeeds — before the CLI's output or error. With `--json`, the final stderr line is the JSON envelope only on failures; a successful `--json` run (for example the typeless-package ESM rule-module success above) prints the JSON result on stdout and only Node's warning lines on stderr, with no error envelope.

### Machine-readable `--json` failures

Every post-parse failure writes one compact JSON line to stderr, leaves stdout empty and exits 2:

```json
{"error":{"code":"manifest-not-found","message":"...","details":{"origin":"/project/sub","searchedPaths":["..."]}}}
```

`details` is always an object. Standard codes are kebab-case, aligned with manifest/problem codes:

- Manifest loader/validation: `manifest-not-found` — upward-walk discovery carries `details.origin` and `details.searchedPaths` (no `details.manifestPath`), while explicit-root or load failures carry `details.manifestPath` (plus `details.searchedPaths` where applicable); also `manifest-invalid-json` and `manifest-invalid`. `manifest-validation-failed` details differ by owner: loader `schemaVersion` failures carry `details.manifestPath` and `details.problems` (`manifest-version-missing` / `manifest-version-unsupported`, no `details.root`); `assertManifestValid` failures carry `details.root` and `details.problems` (codes such as `manifest-field-invalid`), with the CLI enriching `details.manifestPath` from the resolved manifest location so its envelope carries `details.root`, `details.manifestPath` and `details.problems` when a location was resolved.
- Rule modules: `rule-modules-invalid`, `rule-module-path-invalid`, `rule-module-duplicate`, `rule-module-missing`, `rule-module-malformed`, `rule-module-unsupported-syntax`, `rule-module-load-failed`.
- Mode/operational: `coverage-incomplete`, `changed-coverage-incomplete` (`details.problems`), `dead-code-operational-error`, and the fallback `operational-error`.

Human and SARIF error output remains text stderr byte-for-byte, and success JSON is unchanged. Text-only exclusions: `parseCliArgs` usage errors (parsed before the format is complete, including `--json` with invalid `--emit-skill`/`--emit-prompt`/`--explain` combinations), SARIF failures, and `--explain` unknown-rule exit 1. `@mountain/arch` uses kebab-case codes; TrailStep CLI command errors keep their own snake_case codes and do not share this envelope.

The package exports typed authoring helpers and rule-module types for consumers: `defineRuleModule`, `defineRuleModules`, `RuleModule`, `TreeRuleModule`, `RepoRuleModule`, `DeclarativeRuleModule`, `RuleFunction`, `RepoRuleFunction`, `RuleContext`, `RepoRuleContext` and `createDiagnostic`. A declared rule module may import these helpers from `@mountain/arch` (for example `import { createDiagnostic, defineRuleModule } from "@mountain/arch"`); the built CLI finishes its own module evaluation before running, so that package-root import resolves without a module cycle. The launcher fails closed when a declared module is missing or malformed. The package contains no repository-specific paths or policy.

## External tool seams (Biome / Knip defaults)

`budgets.fileLines` models the file-size cap as data: `limit` plus the external tool `owner` and its `rule` id. The defaults are Biome (`owner: "biome"`, `rule: "style/noExcessiveLinesPerFile"`); a consumer may declare another tool (for example `owner: "eslint"`, `rule: "max-lines"`). Non-biome declarations validate, blank or malformed owner/rule values fail closed, and the checker still only reports the cap rather than reimplementing the tool.

The dead-code lane is opt-in through `--dead-code`; `--report` and `--check` never read knip config, an allowlist or pnpm workspace files. When invoked it defaults to `pnpm exec knip --production`, `knip.jsonc` and `dead-code.allowlist.json`, but a consumer policy pack can inject `runKnip`, `knipConfigPath`, `allowlistPath`, `backlogPath` and `packageRoots` through `DeadCodePolicyConfig` (or `runDeadCodeCli` with custom `DeadCodeIo` / its third-argument config). Injected runner/path errors report the configured paths rather than a hardcoded default name. Declared package roots and the public-surface pass come from the manifest's `packageModel`, never from implicit `pnpm-workspace.yaml` / `package.json` discovery; an explicit `packageRoots` config overrides the manifest list.

Built-in catalog constants (`BIOME_OWNED_RULE_IDS`, `METRIC_RULE_IDS`, `REPO_LEVEL_RULE_IDS`, `REVIEW_RULE_IDS`, `STRICT_RULE_IMPLEMENTATIONS`) describe only the built-in rule set. Classify any rule, including consumer rules, through the open registry (`DEFAULT_RULE_REGISTRY`, `createRuleRegistry`) and its `isPerTreeRuleId`/`isRepoLevelRuleId` helpers.

## Consumer policy pack boundary

Repository- or product-specific policy stays outside this package:

- `@mountain/trailstep-policy` (private) owns TrailStep's repo/package rules, rule-home vocabulary, artifact writers (`renderSkill`/`renderPrompt`), dead-code review/supplements and launcher wiring.
- The consumer's `.mountain/arch.manifest.json` owns its trees, conventions, ranks, declared `packageModel`, rule severity/anchor/fix/scope, demotions, exceptions and TrailStep-specific values such as its Biome file-size budget.
- Generated artifacts and reports stay under the consumer's `.mountain/arch/` (or manifest-configured paths) and are not checker source.

The source-mode launcher at `mountain/arch/launch.mjs` remains repository-local for this monorepo's own scripts; it is not part of the published contract. TrailStep's root script is one consumer example:

```sh
# package.json
"arch:check": "node mountain/trailstep-policy/launch.mjs"
```
