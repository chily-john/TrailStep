---
"@trailstep/cli": patch
---

TrailStep skill installation and refresh now run the `skills` CLI in the resolved project root instead of inheriting the process cwd. Running `trailstep init` or `trailstep update` from a nested directory installs and refreshes project skills at the project root without creating a nested `.trailstep` tree, and the injectable skills process runner receives the explicit `{ cwd }` option.
