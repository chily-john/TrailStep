---
"@trailstep/cli": patch
---

Workflow reference resolution now resolves package bundle refs such as `@scope/pkg#name` and legacy discovered package refs against the project root while direct relative file refs and local relative/absolute bundle paths continue to resolve against the invocation cwd. Registered package metadata keeps resolving from its package install root, and workflow suggestions consult the same project-root discovery. This lets `trailstep run`/`describe` from a nested directory resolve project-installed packages without changing local path behavior.
