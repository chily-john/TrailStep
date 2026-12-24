---
"@trailstep/cli": patch
---

TrailStep self-update planning now treats a missing project `package.json` as an empty plan instead of failing with ENOENT, so `trailstep update --project` on a package-less project exits 0 with the existing no-dependency message and runs no package commands, while `trailstep update --all` continues planning its other update scopes. Malformed or non-object project manifests still fail as errors, no manifest is ever created by planning, and each planned update carries its install root so dependency rewrites and installs run in the manifest root they were planned from.
