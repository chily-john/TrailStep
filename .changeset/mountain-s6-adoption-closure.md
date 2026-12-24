---
"@mountain/arch": minor
"@mountain/policy": minor
---

Close the generic checker's adoption contract: finalize the published `@mountain/arch` and `@mountain/policy` READMEs and `mountain-arch --help` for npm install, config discovery, the `schemaVersion: 1` minimal manifest profile and `mountain-init` target defaults, the full shape model, path-only/component adapter limits, external Biome/Knip seams, custom JS/erasable-TS rule modules, the programmatic API, and the consumer policy-pack boundary.

Rule-module loader failures now fail closed with structured problem codes (`rule-module-path-invalid`, `rule-module-missing`, `rule-module-malformed`, `rule-module-unsupported-syntax`, `rule-module-load-failed`). Dead-code reports and errors name the configured knip config and allowlist paths, including malformed-JSON errors (`reviewKnipConfig` accepts an optional config-path label), and injected runner failures are wrapped with runner context. `runArchCheck` enforces that `rules` and `ruleRegistry` are mutually exclusive, and `--emit-skill`/`--emit-prompt` help and README state that the published CLI needs a consumer-injected artifact writer. Stale generic comments/wording (`Biome-owned`, `.svelte` path-only wording) are cleaned up, and tests cover manifest `ruleModules` overriding a built-in rule id, `DeadCodePolicyConfig` as `runDeadCodeCli`'s third argument with explicit `packageRoots`, and unsupported TypeScript enum rule modules failing closed.
