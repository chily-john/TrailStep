# @mountains/arch

Generic architecture checker: graph engine, open rule registry, scorecard, SARIF, changed-scope analysis, ratchet, explain, and the knip-backed dead-code lane.

A consumer configures the checker with a JSON manifest in `<project-root>/.mountain/arch.manifest.json` loaded through `@mountains/policy`. Consumer rule modules are registered either through `runArchCheck({ root, manifest?, rules })` or by declaring project-root-relative paths in the manifest's `ruleModules` array; each module exports a rule-module array (named `rules`, default, or its single exported array), and the generic launcher loads them over the built-ins:

```sh
node mountains/arch/launch.mjs --check
```

The launcher fails closed when a declared module is missing or malformed. The package contains no repository-specific paths or policy.
