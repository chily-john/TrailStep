---
"@mountain/arch": minor
"@mountain/policy": minor
---

Add `schemaVersion: 1` to the architecture manifest schema and loader, failing closed with a clear error on missing or unsupported versions. Define the minimal single-tree manifest profile: omitted ranks, package layers, roster tables, conventions, budgets, rules and other optional fields fall back to neutral generic defaults while declared values are still validated; an omitted `folderLexicon` stays undeclared so N-4 is inert for that tree. `@mountain/policy` exports `MANIFEST_SCHEMA_VERSION`, `SUPPORTED_MANIFEST_SCHEMA_VERSIONS`, `manifestSchemaVersionProblem`, `ManifestSchemaVersionProblem`, `normalizeArchRegistry`, and the neutral defaults `DEFAULT_DOC_URI`, `DEFAULT_PLACEMENT_COUNTERS` and `DEFAULT_POLICY_REVIEWED_ON`; a minimal non-repository TypeScript project validates and runs report/check cleanly. TrailStep's manifest declares `schemaVersion: 1` explicitly.
