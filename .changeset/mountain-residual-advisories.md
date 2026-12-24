---
"@mountain/arch": patch
"@mountain/policy": patch
---

Close residual architecture-checker advisories:

- `@mountain/arch`: `--ratchet` manifest containment now uses the shared `isInside` path check, so an inside-root manifest whose basename starts with `..` (for example `..arch.manifest.json`) loads correctly while genuinely outside-root manifests still fail closed with exit 2.
- `@mountain/policy`: declared `trees[].root` values now follow the same canonical project-relative path rules and canonical duplicate detection as `packageModel` roots, with structured `tree-root-invalid`/`tree-root-duplicate` problems (canonical `.` and normal relative paths remain valid). Package-model validation now checks tree membership before `package.json` existence/validity, so a tree-less root reports `package-model-root-unlisted` instead of a manifest-file error.
- `@mountain/arch`: `G9`/package-model collection no longer throws a raw error when a caller bypasses manifest validation with a tree-less package root; it skips that root and emits a structured `package-model-root-unlisted` diagnostic. The packed-tarball consumer check now bounds child processes with explicit timeouts and reports spawn/timeout failures.
- Generic comments/README wording were refreshed for injected knip config paths and external-tool-owned rules.
