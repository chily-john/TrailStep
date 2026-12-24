---
"@mountain/policy": minor
"@mountain/arch": minor
---

Tool seams and custom rule authoring for the generic architecture checker.

- `budgets.fileLines` is now `{ limit, owner, rule }` with Biome defaults (`owner: "biome"`, `rule: "style/noExcessiveLinesPerFile"`). Literal Biome validation is removed: a non-biome external owner/tool declaration validates, malformed or blank declarations fail closed, and TrailStep keeps its Biome values.
- The dead-code lane's runner, config paths, allowlist/backlog paths and package roots are injectable through `DeadCodePolicyConfig` (`runKnip`, `knipConfigPath`, `allowlistPath`, `backlogPath`, `packageRoots`). Package roots now come from the manifest's declared `packageModel`, never implicit `pnpm-workspace.yaml` / `package.json` discovery, and `--report`/`--check` do not require knip/pnpm files unless `--dead-code` is invoked. TrailStep's policy pack wires its existing knip review, supplements and paths unchanged.
- Custom rule modules can be compiled JS (ESM/CJS) or erasable TypeScript run directly on Node 24; `defineRuleModule` and `defineRuleModules` typed authoring helpers are exported from `@mountain/arch`. Manifest `ruleModules` traversal and malformed modules fail closed with structured errors.
- Built-in-only rule catalog exports are documented as built-in catalog classifications rather than registry classifications, and stale generic comments (including the outdated `.svelte` path-only claim) are corrected.
