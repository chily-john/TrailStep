# @mountain/policy

Generic architecture manifest schema, default rule pack, severity presets, and the JSON manifest loader for `.mountain/arch.manifest.json`.

## Manifest schema

A consumer manifest declares `schemaVersion: 1`. Missing or unsupported versions fail closed in both `loadArchRegistry` and `manifestProblems`/`assertManifestValid`; unknown versions are never guessed.

The minimal profile requires only the schema version, one tree (its kebab-case `id`, optional `root`, defaulting to `.`) and the matching `tsconfig.json`. Omitted optional fields receive neutral generic defaults: empty ranks/unranked groups/rosters, the default tree conventions and budgets, the full built-in rule pack in `DEFAULT_RULE_PACK` order, default document URI, and empty exemptions/demotions/out-of-scope tables. Full schema features remain available when declared; explicit malformed values are still rejected fail-closed.

```json
{
  "schemaVersion": 1,
  "trees": [{ "id": "site", "root": "." }]
}
```

Package/workspace rules are opt-in through the optional top-level `packageModel`. Each declared root must be a project-relative folder with a `package.json` manifest and a matching tree (the tree supplies its layer and analyzed sources):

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

When `packageModel` is omitted, generic tree analysis never reads `pnpm-workspace.yaml`, workspace globs or `package.json`, and package-level rules skip cleanly. A declared but malformed model (wrong shape, invalid/missing root, unreadable `package.json`) fails closed with structured manifest problems.

`loadArchRegistry` returns the normalized, deep-frozen registry. Manifest `ruleModules` stay project-root-relative and consumer rules register through the checker's open rule registry.
