---
"@mountain/arch": patch
"@mountain/policy": patch
---

Close four architecture-checker cleanup advisories:

- `@mountain/arch`: `--ratchet` manifest containment now canonicalizes the project root and manifest path with `realpathSync`, so a symlink resolving outside the root fails closed with exit 2 while inside-root paths (including `..`-prefixed basenames) still load.
- `@mountain/arch`: `evaluatePackageRule` now emits structured `G9` `package-model-root-unlisted` diagnostics for `PackageInput.undeclaredRoots`, matching `runPackageRule` when called directly.
- `@mountain/policy`: tree/package-model roots, tree include globs, tree exclude/adapter globs, and rule-scope globs reject only a `..` path segment, allowing folder names such as `packages/a..b` while still rejecting `../x`, `a/../b`, `..`, and backslash forms such as `..\\x`.
- `@mountain/arch`: manifest rule-module loading and `displayPath` use the shared `isInside` containment helper, so an inside-root `..rules.mjs` loads while an outside traversal fails closed.
