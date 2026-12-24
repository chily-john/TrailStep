---
"@trailstep/cli": patch
---

`trailstep update --all` now also plans and applies TrailStep package updates for official `@trailstep/*` dependencies listed in the global packages manifest (`<homeDir>/.trailstep/packages/package.json`), using the same peer-compatible self-update resolver as project updates. Dependency rewrites and package-manager installs run only in the global packages root, non-TrailStep global dependencies and the project `package.json` stay untouched, a missing global manifest is an empty plan that is never created, and planning output names the global provider install root. Bare `trailstep update` remains global CLI only, and `--project`, `--workflows`, and `--workflow` do not touch the global provider manifest.
