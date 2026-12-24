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

When `packageModel` is omitted, generic tree analysis never reads `pnpm-workspace.yaml`, workspace globs or `package.json`, and package-level rules skip cleanly. A declared but malformed model (wrong shape, non-canonical/duplicate/missing root, root with no matching tree, unreadable `package.json`) fails closed with structured manifest problems.

`loadArchRegistry` returns the normalized, deep-frozen registry. Manifest `ruleModules` stay project-root-relative and consumer rules register through the checker's open rule registry; malformed or traversal entries fail closed as structured validation problems.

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
