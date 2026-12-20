# @mountains/arch

Generic architecture checker: graph engine, open rule registry, scorecard, SARIF, changed-scope analysis, ratchet, explain, and the knip-backed dead-code lane.

A consumer configures the checker with a JSON manifest in `<project-root>/.mountain/arch.manifest.json` loaded through `@mountains/policy`, and registers additional rule modules through `runArchCheck({ root, manifest?, rules })` or the CLI launcher. The package contains no repository-specific paths or policy.
