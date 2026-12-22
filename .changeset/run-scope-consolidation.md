---
"@trailstep/core": minor
"@trailstep/cli": patch
"@trailstep/mcp": patch
---

One project/runs-root scope resolver for every surface. `resolveProjectScope` in core (exported with
`ProjectScope`, `ResolveProjectScopeOptions`, `ProjectScopeRunsRootSource`,
`TRAILSTEP_PROJECT_ROOT_ENV`) resolves the project root (env override, `.trailstep` marker, `.git`
ancestor, then `package.json` ancestor) and the runs root from it; `TRAILSTEP_RUNS_ROOT` now resolves
against the project root. `RunDirectoryContext.cwd` is renamed to `projectRoot`, and
`resolveRunDirectory` returns `{ kind: "found" | "candidate" | "missing" }`.

`@trailstep/cli` read/control commands (`runs`, `watch`, `output`, `answer`, `cancel`, `storage`) and
config commands (`agents`, `providers`) now anchor on the resolved project root, matching
`run`/`continue`/`retry`; running from a nested directory no longer creates or reads a second
`.trailstep/` tree. `@trailstep/mcp` tools and the dashboard consume the same scope, so
`TRAILSTEP_RUNS_ROOT` is honored by the dashboard too. MCP `trst_answer` and `trst_resume` now
default their environment to `process.env` when no explicit `env` is supplied (matching
`trst_watch` and `run_workflow`), so `TRAILSTEP_RUNS_ROOT`/`TRAILSTEP_PROJECT_ROOT` apply without
extra wiring, and `trailstep mcp` anchors its startup legacy tool JSON cleanup, config layer, and
resources on the resolved project root rather than the invocation cwd. The CLI's duplicated root/runs-root
modules are deleted.
