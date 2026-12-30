# @trailstep/trailtest

## 0.1.1

### Patch Changes

- b68593f: DRAIN3 D3 sweep defaults:
  
  - `trst_resume` now checks the durable run lock and takes a short-lived per-run resume claim before spawning, so a second concurrent or retrying call attaches with `status: "already-running"`, `alreadyRunning: true`, and never launches a duplicate `trailstep continue` child.
  - `trst_resume` attributes detached-continue progress to the spawned child's pid (new lock nonce or trail growth while it owns the lock) instead of treating any run-global trail growth or lock change as evidence this resume started; the returned status remains the run's whole-trail state.
  - The strict dead-code gate now fails on unallowlisted non-symbol findings (unused files, dependencies, duplicates, and future knip `other` classes), joined by a new `other` allowlist surface with `kind` + expiry discipline. The unused root `@trailstep/provider-pi` dependency is removed, the duplicate `@trailstep/trailtest` `testkitPackageMarker` alias is deleted, and the accepted-but-unwired provider evidence loader is allowlisted with finding `AS13-5` and an expiry as a product decision while its test-support fixtures are permanent test-only file entries.
  - The dead production file `ProviderEvidenceLoader` remains as the accepted ARCH-003 extension point (allowlisted, not deleted); test-support fixture files are allowlisted as permanent test-only fixtures.
  - `scripts/check-lockfile-sync.ts` now also compares the lockfile `settings` block against declared `pnpm-workspace.yaml`/legacy `.npmrc` settings and pnpm defaults; the inert `.npmrc` `auto-install-peers=false` line is removed so the lockfile's `autoInstallPeers: true` matches pnpm's default.
  - The create-flows inventory contract tests now assert the repo-local `scripts/arch-inventory.ts` exists instead of skipping when it is missing.
- Updated dependencies [6ffb5ce]
- Updated dependencies [6936e51]
- Updated dependencies [d2a04e3]
- Updated dependencies [d2a04e3]
- Updated dependencies [1d83795]
- Updated dependencies [1d83795]
- Updated dependencies [1d83795]
- Updated dependencies [b68593f]
- Updated dependencies [ee0e38a]
- Updated dependencies [57ae516]
- Updated dependencies [28e385b]
- Updated dependencies [b68593f]
- Updated dependencies [2464169]
- Updated dependencies [f3f4330]
- Updated dependencies [0add27f]
- Updated dependencies [63668c9]
- Updated dependencies [d96339a]
- Updated dependencies [287322e]
- Updated dependencies [149207d]
- Updated dependencies [36b8e78]
- Updated dependencies [41d265a]
- Updated dependencies [41d265a]
- Updated dependencies [a913069]
- Updated dependencies [41d265a]
- Updated dependencies [b325d31]
- Updated dependencies [adaa8e2]
- Updated dependencies [0add27f]
- Updated dependencies [0add27f]
- Updated dependencies [afb8884]
- Updated dependencies [6fac905]
- Updated dependencies [7fbbe20]
- Updated dependencies [9f952e7]
- Updated dependencies [0add27f]
- Updated dependencies [49fb146]
  - @trailstep/core@0.11.0
