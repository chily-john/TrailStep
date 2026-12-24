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

`loadArchRegistry` returns the normalized, deep-frozen registry. Manifest `ruleModules` stay project-root-relative and consumer rules register through the checker's open rule registry.
