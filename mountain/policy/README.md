# @mountain/policy

Generic architecture manifest schema, neutral default rule pack, validation, and the JSON manifest loader for `.mountain/arch.manifest.json`.

The package owns manifest data shapes and fail-closed validation only. It contains no repository paths, package names, rule implementations or project-specific policy values; consumer manifests and policy packs supply those.

## Install

`@mountain/policy` is a library dependency of `@mountain/arch` and consumer tooling:

```sh
npm install --save-dev @mountain/policy
# pnpm equivalent
pnpm add -D @mountain/policy
```

## Manifest schema and `schemaVersion: 1`

A consumer manifest declares `schemaVersion: 1`. Missing or unsupported versions fail closed in both `loadArchRegistry` and `manifestProblems`/`assertManifestValid`; unknown versions are never guessed. The CLI maps manifest validation failures to exit 2.

The minimal profile requires only the schema version, one tree (its kebab-case `id`, optional `root` defaulting to `.`) and the matching `tsconfig.json`:

```json
{
  "schemaVersion": 1,
  "trees": [{ "id": "site", "root": "." }]
}
```

Omitted optional fields receive neutral generic defaults: empty ranks/unranked groups/roster tables, the default tree conventions and budgets, the full built-in rule pack in `DEFAULT_RULE_PACK` order, default document URI, and empty exemptions/demotions/out-of-scope tables. An omitted `folderLexicon` stays undeclared rather than receiving a default, so N-4 is inert for that tree until a lexicon is declared. Full schema features remain available when declared; explicit malformed values (including declared `null`s) are rejected fail-closed with structured problems (`manifest-field-invalid` etc.). There are no built-in presets beyond this minimal profile; every declared aspect is overridable. This minimal profile plus the neutral defaults are the target config inputs for a future `mountain-init` generator.

## Config discovery and loading

`loadArchRegistry(root, options)` reads `<root>/<configDirectory>/<fileName>` by default (`.mountain/arch.manifest.json`) and returns the normalized, deep-frozen `ArchRegistry`. Options:

- `configDirectory` — config directory name inside the project root (default `.mountain`).
- `fileName` — manifest filename (default `arch.manifest.json`).
- `manifestPath` — explicit manifest file path; relative paths resolve against `root` (or the invocation start for `resolveArchProjectLocation`).

`resolveArchProjectLocation(start, options)` walks up from `start` until `<ancestor>/.mountain/arch.manifest.json` exists and throws with every searched path when absent. Explicit overrides: `root` (skips the walk), `configDirectory`, `fileName`, and `manifestPath` (a relative `manifestPath` resolves against an explicit `root` when given, otherwise `start`). No `pnpm-workspace.yaml`, `package.json` or git repository is required for config discovery.

Exports include `MOUNTAIN_CONFIG_DIRECTORY`, `ARCH_MANIFEST_FILE`, `archManifestPath`, `resolveArchProjectLocation`, `loadArchRegistry`, `ManifestError`, `ManifestErrorDetails`, `MANIFEST_SCHEMA_VERSION`, `SUPPORTED_MANIFEST_SCHEMA_VERSIONS`, `manifestSchemaVersionProblem`, `normalizeArchRegistry`, `manifestProblems`, `assertManifestValid`, `registryProblems`, `treeBodyProblems` and `validateRuleModules`.

### Structured load and validation errors

`loadArchRegistry`, `resolveArchProjectLocation` and `assertManifestValid` throw `ManifestError` with a stable kebab-case `code`, the unchanged human `message`, and a `details` object (never undefined). `manifestProblems` is unchanged and still returns the problem list.

- `manifest-not-found` — upward-walk discovery carries `details.origin` and `details.searchedPaths` (no `details.manifestPath`); explicit-root/load lookups carry `details.manifestPath` (plus `details.searchedPaths` where applicable).
- `manifest-invalid-json` — `details.manifestPath`.
- `manifest-invalid` — non-object JSON, with `details.manifestPath`.
- `manifest-validation-failed` — loader schema-version failures carry `details.manifestPath` and `details.problems` with `manifest-version-missing` / `manifest-version-unsupported`; `assertManifestValid` carries `details.root` and `details.problems`.

The CLI enriches `details.manifestPath` from the resolved manifest location when available. See `@mountain/arch`'s README for the `--json` error envelope and for `.ts` rule-module module-type requirements (nearest package.json `"type"`, `.mts`/`.mjs`, or Node syntax detection — an ESM-syntax `.ts` rule module loaded as ESM under a nearest package.json present without `"type"` emits a `MODULE_TYPELESS_PACKAGE_JSON` warning on stderr even on success, while a CommonJS-syntax `.ts` module there can succeed with empty stderr).

## Project shape model

The manifest is JSON data covering the full project shape:

- `trees` — arbitrary project-relative folder roots (`id`, `root`, `layer`, `gate`, optional `tsconfig`, `include`/`exclude`, `sourceExtensions`, per-tree `adapters`, `ranks`, `unrankedGroups`, `typeOnlyFamilies`, `contractFamilyRoots`, `dispatchers`, `conventions`, `concepts`, `facts`, `ruleHomes`, `folderLexicon`, `docUri`). Each declared tree `root` follows the same canonical project-relative path rules as a `packageModel` root (`"."` or a normal relative path; no `./`, trailing or doubled `/`, or `..` traversal), and duplicates are detected after canonicalization.
- `treeLayers` and rank maps: `ranks[]` with `rank`, `docGroups`, `forbiddenPeers`, `groups[]`; `unrankedGroups[]` with `allowedImportRanks`. Rank levels and group names are open validated vocabularies, not fixed ladders.
- Conventions (`ArchConventions`): internal/public-surface/cross-cutting-test folder names, test/type-only/schema suffixes, fixture/banned folder names, reserved filenames, thresholds and concept-overlap settings.
- Budgets: `folderWidth` gates and `fileLines` (`{ limit, owner, rule }`).
- Scopes: `RuleScope` with project-relative `include`/`exclude` globs and `groups`/`ranks` selectors; unknown fields fail closed.
- Demotion protocol and records: `demotionProtocol` (`minimumNoiseCount`, reviewed commit requirement, review date) and `demotions[]` with rule, scope, `strict → report`, noise count, reason, reviewed commit and ISO expiry validated against the review date.
- Optional rosters: `concepts`, `facts`, `ruleHomes`, `ruleHomeVocabulary`, `folderLexicon`, `testQuality`, `coverageExemptions`, `sourceOutOfScope` and `placementCounters`.

### Optional package model

Package/workspace rules are opt-in through the optional top-level `packageModel`. Each declared root must be a canonical project-relative folder path (`"."` for the project root; no `./`, trailing or doubled `/`, or `..` traversal), carry a `package.json` manifest, and match a declared tree root (the tree supplies its layer and analyzed sources). Declared roots are unique after canonicalization, and a root without a matching tree is rejected even when a coverage exemption exists:

```json
{
  "schemaVersion": 1,
  "packageModel": { "packages": ["apps/web", "packages/lib"] },
  "trees": [
    { "id": "web", "root": "apps/web" },
    { "id": "lib", "root": "packages/lib" }
  ]
}
```

When `packageModel` is omitted, generic tree analysis never reads `pnpm-workspace.yaml`, workspace globs or `package.json`, and package-level rules skip cleanly. A declared but malformed model (wrong shape, non-canonical/duplicate/missing root, root with no matching tree, unreadable `package.json`) fails closed with structured manifest problems; tree membership is checked before reading `package.json`, so a tree-less root reports `package-model-root-unlisted`. `packageModelRoots(model)` returns the sorted, deduplicated declared roots (empty when absent).

### Adapters and custom rule module paths

Trees declare `LanguageAdapter` entries (`id`, `extension`, optional `query`, `role` of `asset`/`component`/`path-only`, optional `parser` and `include`). Validation fails closed for malformed roles/extensions/queries, duplicate ids or `(extension, query)` pairs, one extension declared under two roles, a parser on `asset`/`path-only`, a missing component parser, an unknown parser kind outside the supplied registry vocabulary, and vacuous include globs. Path-only adapters allow an omitted tsconfig; an explicit missing tsconfig still fails closed. `DEFAULT_UNCLASSIFIED_SOURCE_EXTENSIONS` lists source-like extensions that must be classified (cleared by a path-only adapter, a tree exclude with reason, a `sourceOutOfScope` record, or verified component coverage). Helpers include `treeAdapters`, `treePathOnlyAdapters`, `treeHasPathOnlyAdapter`, `treePathOnlyExtensions`, `treeComponentExtensions`, `treeSourceExtensions`, `treeIncludeGlobs`, `treeExcludeGlobs`, `treeExcludeProblem`, `treeAllowsMissingTsconfig`, `treeAdapterProblems` and `DEFAULT_COMPONENT_PARSERS`.

Manifest `ruleModules` are project-root-relative paths validated fail-closed (`rule-modules-invalid`, `rule-module-path-invalid`, `rule-module-duplicate`). Validation accepts the run's registered component parser vocabulary through `ManifestValidationOptions` / `RegistryValidationOptions`.

### Budgets and external file-size tools

`budgets.fileLines` declares `{ limit, owner, rule }`. The default is Biome (`limit: 600`, `owner: "biome"`, `rule: "style/noExcessiveLinesPerFile"`). `owner` names the external tool that owns the line cap and `rule` names its rule id, so a consumer may declare another tool:

```json
{
  "budgets": {
    "folderWidth": { "owner": { "gate": 8 }, "bandRoot": { "gate": 12 } },
    "fileLines": { "limit": 500, "owner": "eslint", "rule": "max-lines" }
  }
}
```

Declared `owner` and `rule` must be non-empty strings and unknown keys are rejected fail-closed; the checker only reports the cap, never reimplements the tool.

## Consumer policy boundary

`@mountain/policy` exports neutral defaults (`DEFAULT_RULE_PACK`, `DEFAULT_TREE_CONVENTIONS`, `DEFAULT_BUDGETS`, `DEFAULT_DEMOTION_PROTOCOL`, `DEFAULT_DOC_URI`, `DEFAULT_PLACEMENT_COUNTERS`, `SEVERITY_PRESETS`) and types/validators only. TrailStep-specific rule implementations, rule homes, artifact writers, dead-code review/allowlist data and launch wiring live in the private consumer pack `@mountain/trailstep-policy`; TrailStep's manifest values live in `.mountain/arch.manifest.json`. Keeping those in the consumer is what lets a different project use `@mountain/arch` + `@mountain/policy` with its own shape and rules.
